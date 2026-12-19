import { createHash } from "node:crypto"

import { EMBEDDING_RETRY } from "@workspace/shared/lib/embedding-guardrails"
import type { EmbedResult } from "@workspace/shared/types/embedding"

import type { EmbeddingRepository, MemoryEmbeddingRecord } from "../../../domain/ports/embedding.repository"
import type { Logger } from "../../../domain/ports/logger.port"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type {
  ProviderPort,
  ProviderRegistry,
} from "../../../domain/ports/provider.port"
import {
  EmbeddingProviderError,
  EmbeddingUnavailableError,
} from "../../../domain/errors"
import type { Memory } from "../../../domain/entities/memory.entity"

import type { EmbeddingRuntimeConfig } from "./embedding-config"
import { isProviderId } from "./embedding-config"
import {
  EMBEDDING_RETRY_PROFILES,
  computeEmbeddingRetryDelay,
  isRetryableEmbeddingErrorForProfile,
  type EmbeddingRetryProfile,
} from "./embedding-retry"

export interface MemoryEmbeddingServiceDeps {
  repository: EmbeddingRepository
  registry: ProviderRegistry
  providerInstanceRepository: ProviderInstanceRepository
  memoryRepository: MemoryRepository
  logger?: Logger
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}

export interface EmbedTextsResult {
  vectors: Float32Array[]
  dimension: number
  model?: string
}

export interface EmbedTextsOptions {
  profile?: EmbeddingRetryProfile
  shouldStop?: () => boolean
}

/**
 * Produces and persists derived memory vectors.
 *
 * Every provider interaction is best effort: a missing `embed`, a provider
 * error or a timeout resolves to `null` so callers keep the lexical path. Vectors
 * are L2-normalized, so cosine similarity is a plain dot product.
 */
export class MemoryEmbeddingService {
  constructor(private readonly deps: MemoryEmbeddingServiceDeps) {}

  /** Stable hash of the embedded text. The actor is deliberately excluded. */
  textHash(memory: Pick<Memory, "title" | "description">): string {
    return createHash("sha256")
      .update(`${memory.title}\n${memory.description}`)
      .digest("hex")
  }

  async embedTexts(
    input: {
      texts: string[]
      config: EmbeddingRuntimeConfig
    },
    options: EmbedTextsOptions = {},
  ): Promise<EmbedTextsResult | null> {
    if (input.texts.length === 0) return { vectors: [], dimension: 0 }

    let adapter: ProviderPort | null
    try {
      adapter = await this.resolveAdapter(input.config)
    } catch {
      return null
    }
    if (!adapter || typeof adapter.embed !== "function") return null

    const profile = options.profile ?? "interactive"
    const policy = EMBEDDING_RETRY_PROFILES[profile]
    const retryConfig = input.config.retry ?? {
      enabled: EMBEDDING_RETRY.enabledDefault,
      maxAttempts: EMBEDDING_RETRY.defaultMaxAttempts,
    }
    const configuredAttempts = Math.max(1, retryConfig.maxAttempts)
    const maxAttempts = !retryConfig.enabled
      ? 1
      : profile === "interactive"
        ? Math.min(configuredAttempts, 2)
        : configuredAttempts
    const startedAt = Date.now()
    const sleep =
      this.deps.sleep ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const random = this.deps.random ?? Math.random

    let attempt = 0
    while (attempt < maxAttempts) {
      attempt += 1
      try {
        const result = await adapter.embed({
          texts: input.texts,
          model: input.config.model,
        })
        const parsed = this.parseEmbedResult(result, input.texts)
        if (attempt > 1) {
          this.deps.logger?.debug("Embedding succeeded after retry", {
            provider: input.config.provider,
            model: input.config.model,
            attempt,
            maxAttempts,
          })
        }
        return parsed
      } catch (error) {
        this.logFailedAttempt(input.config, attempt, maxAttempts, error)
        if (
          attempt >= maxAttempts ||
          !isRetryableEmbeddingErrorForProfile(error, profile) ||
          options.shouldStop?.()
        ) {
          return null
        }
        const delay = computeEmbeddingRetryDelay(profile, attempt, random)
        if (
          policy.deadlineMs !== null &&
          Date.now() + delay > startedAt + policy.deadlineMs
        ) {
          return null
        }
        await sleep(delay)
        if (options.shouldStop?.()) return null
      }
    }
    return null
  }

  async embedMemory(input: {
    memory: Memory
    config: EmbeddingRuntimeConfig
  }): Promise<MemoryEmbeddingRecord | null> {
    const embedded = await this.embedTexts({
      texts: [`${input.memory.title}\n${input.memory.description}`],
      config: input.config,
    })
    if (!embedded) return null

    const vector = embedded.vectors[0]
    if (!vector) return null
    if (
      input.config.dimension !== null &&
      vector.length !== input.config.dimension
    ) {
      return null
    }

    const record = {
      memoryId: input.memory.id,
      provider: input.config.provider,
      model: embedded.model ?? input.config.model,
      dimension:
        input.config.dimension ?? embedded.dimension ?? vector.length,
      vector,
      textHash: this.textHash(input.memory),
    }

    try {
      // Drop the vector if the memory was edited or deleted while the provider
      // was computing it: `text_hash` in retrieval stays the last line of defense.
      const current = await this.deps.memoryRepository.findById(
        input.memory.id,
      )
      if (!current || this.textHash(current) !== record.textHash) return null
      await this.deps.repository.upsert(record)
    } catch {
      return null
    }

    const now = new Date()
    return { ...record, createdAt: now, updatedAt: now }
  }

  async embedQuery(input: {
    text: string
    config: EmbeddingRuntimeConfig
  }): Promise<Float32Array | null> {
    const embedded = await this.embedTexts({
      texts: [input.text],
      config: input.config,
    })
    const vector = embedded?.vectors[0]
    if (!vector) return null
    if (
      input.config.dimension !== null &&
      vector.length !== input.config.dimension
    ) {
      return null
    }
    return vector
  }

  private parseEmbedResult(
    result: EmbedResult,
    texts: string[],
  ): EmbedTextsResult {
    if (!result || !Array.isArray(result.vectors)) {
      throw new EmbeddingProviderError(
        "invalid-response",
        "The embedding provider returned a malformed result.",
        null,
      )
    }
    if (result.vectors.length !== texts.length) {
      throw new EmbeddingProviderError(
        "invalid-response",
        "The embedding provider returned a mismatched number of vectors.",
        null,
      )
    }
    if (
      !result.vectors.every(
        (vector) =>
          Array.isArray(vector) &&
          vector.length > 0 &&
          vector.every(
            (value) => typeof value === "number" && Number.isFinite(value),
          ),
      )
    ) {
      throw new EmbeddingProviderError(
        "invalid-response",
        "The embedding provider returned a malformed vector.",
        null,
      )
    }
    const vectors = result.vectors.map((vector) => normalize(vector))
    const dimension =
      result.dimension > 0 ? result.dimension : (vectors[0]?.length ?? 0)
    if (dimension <= 0) {
      throw new EmbeddingProviderError(
        "invalid-response",
        "The embedding provider returned an empty vector.",
        null,
      )
    }
    if (
      result.dimension > 0 &&
      vectors.some((vector) => vector.length !== result.dimension)
    ) {
      throw new EmbeddingProviderError(
        "invalid-response",
        "The embedding provider returned mismatched vector dimensions.",
        null,
      )
    }
    return {
      vectors,
      dimension,
      ...(result.model ? { model: result.model } : {}),
    }
  }

  private logFailedAttempt(
    config: EmbeddingRuntimeConfig,
    attempt: number,
    maxAttempts: number,
    error: unknown,
  ): void {
    if (!this.deps.logger) return
    const details =
      error instanceof EmbeddingProviderError
        ? {
            errorClass: error.name,
            code: error.code,
            kind: error.kind,
            httpStatus: error.httpStatus,
          }
        : { errorClass: error instanceof Error ? error.name : "Error" }
    this.deps.logger.warn("Embedding attempt failed", {
      provider: config.provider,
      model: config.model,
      attempt,
      maxAttempts,
      ...details,
    })
  }

  private async resolveAdapter(
    config: EmbeddingRuntimeConfig,
  ): Promise<ProviderPort | null> {
    if (!isProviderId(config.provider)) {
      throw new EmbeddingUnavailableError(
        `Unknown embedding provider: ${config.provider}`,
      )
    }
    if (config.providerInstanceId) {
      const instance = await this.deps.providerInstanceRepository.findById(
        config.providerInstanceId,
      )
      if (!instance) {
        throw new EmbeddingUnavailableError(
          `Provider instance '${config.providerInstanceId}' not found.`,
        )
      }
      if (instance.kind !== config.provider) {
        throw new EmbeddingUnavailableError(
          `Provider instance '${config.providerInstanceId}' does not match '${config.provider}'.`,
        )
      }
      return this.deps.registry.createAdapter(instance)
    }
    try {
      return await this.deps.registry.getAdapter(config.provider)
    } catch (error) {
      throw new EmbeddingUnavailableError((error as Error).message)
    }
  }
}

const normalize = (vector: readonly number[]): Float32Array => {
  const norm = Math.sqrt(
    vector.reduce((sum, value) => sum + value * value, 0),
  )
  const values = vector.map((value) => (norm === 0 ? 0 : value / norm))
  return Float32Array.from(values)
}
