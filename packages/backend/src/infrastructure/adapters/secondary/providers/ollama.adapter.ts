import type { CapabilityClaim } from "@workspace/shared/types/model-capabilities"
import type { EmbedRequest, EmbedResult } from "@workspace/shared/types/embedding"
import { normalizeModelIdentity } from "@workspace/shared/lib/model-capabilities"
import type { ProviderModel, ProviderStatus } from "@workspace/shared/types/provider"

import {
  ProviderError,
  ProviderTimeoutError,
} from "../../primary/middlewares/error-handler"
import { EmbeddingProviderError } from "../../../../domain/errors"
import type { Logger } from "../../../../domain/ports/logger.port"
import type { ProviderPort } from "../../../../domain/ports/provider.port"
import type { GenerateOptions, PromptContext, StreamChunk } from "../../../../domain/value-objects/prompt-context"

export interface OllamaAdapterOptions {
  baseUrl: string
  timeoutMs: number
  streamingTimeoutMs: number
  logger: Logger
}

/**
 * Adapter for a local Ollama instance (HTTP against `/api/tags`).
 *
 * As of S1 it only implements `validateConnection` and `listModels`. Response
 * generation arrives in S4 with its own adapter that translates
 * `PromptContext` into Ollama's `/api/chat` format.
 */
export class OllamaAdapter implements ProviderPort {
  constructor(private readonly options: OllamaAdapterOptions) {}

  private get baseUrl(): string {
    return this.options.baseUrl.replace(/\/+$/, "")
  }

  private async fetchWithTimeout(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(),
      this.options.timeoutMs,
    )
    try {
      return await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      })
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        throw new ProviderTimeoutError(
          `Ollama did not respond within ${this.options.timeoutMs}ms.`,
        )
      }
      throw new ProviderError(
        "PROVIDER_CONNECTION_FAILED",
        `Could not reach Ollama: ${(error as Error).message}`,
      )
    } finally {
      clearTimeout(timer)
    }
  }

  private toOllamaMessages(context: PromptContext): Array<{ role: string; content: string }> {
    return [
      { role: "system", content: context.systemPrompt },
      ...context.messages.map((m) => ({ role: m.role, content: m.content })),
    ]
  }

  private toOllamaOptions(options?: GenerateOptions): Record<string, unknown> {
    const opts: Record<string, unknown> = {}
    if (options?.temperature !== undefined) opts.temperature = options.temperature
    if (options?.maxTokens !== undefined) opts.num_predict = options.maxTokens
    if (options?.topP !== undefined) opts.top_p = options.topP
    if (options?.frequencyPenalty !== undefined) opts.frequency_penalty = options.frequencyPenalty
    if (options?.presencePenalty !== undefined) opts.presence_penalty = options.presencePenalty
    if (options?.stopSequences !== undefined && options.stopSequences.length > 0) opts.stop = options.stopSequences
    return opts
  }

  async validateConnection(): Promise<ProviderStatus> {
    try {
      const response = await this.fetchWithTimeout("/api/tags", {
        method: "GET",
      })
      if (response.ok) return "available"
      this.options.logger.warn("Ollama responded with non-OK status", {
        status: response.status,
      })
      return "unavailable"
    } catch (error) {
      if (error instanceof ProviderTimeoutError) {
        this.options.logger.warn("Ollama timed out on validateConnection")
        return "unavailable"
      }
      this.options.logger.warn(
        "Ollama connection failed",
        { message: (error as Error).message },
      )
      return "unavailable"
    }
  }

  async listModels(): Promise<{
    models: ProviderModel[]
    manualEntryRequired: boolean
  }> {
    try {
      const response = await this.fetchWithTimeout("/api/tags", {
        method: "GET",
      })
      if (!response.ok) {
        throw new ProviderError(
          "PROVIDER_CONNECTION_FAILED",
          `Ollama /api/tags returned ${response.status}`,
        )
      }
      const body = (await response.json()) as {
        models?: Array<{ name: string }>
      }
      const models: ProviderModel[] = (body.models ?? []).map((m) => ({
        id: m.name,
        name: m.name,
      }))
      return { models, manualEntryRequired: false }
    } catch (error) {
      if (error instanceof ProviderTimeoutError) throw error
      if (error instanceof ProviderError) throw error
      throw new ProviderError(
        "PROVIDER_CONNECTION_FAILED",
        `Failed to list Ollama models: ${(error as Error).message}`,
      )
    }
  }

  /**
   * Reads the context window from `/api/show`. An explicit `num_ctx` in the
   * model parameters wins over the architecture default (`*.context_length`).
   * Detection is best effort: a provider that cannot answer returns null so
   * the UI falls back to the manual presets.
   */
  async getModelContextWindow(model: string): Promise<number | null> {
    const claims = await this.resolveCapabilities(model)
    return claims[0]?.contextWindow ?? null
  }

  async resolveCapabilities(model: string): Promise<CapabilityClaim[]> {
    try {
      const response = await this.fetchWithTimeout("/api/show", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      })
      if (!response.ok) {
        this.options.logger.warn("Ollama /api/show returned non-OK status", {
          model,
          status: response.status,
        })
        return []
      }
      const body = (await response.json()) as {
        parameters?: string
        model_info?: Record<string, unknown>
      }
      const contextWindow = this.readContextWindow(body)
      if (contextWindow === null) return []
      return [
        {
          source: "runtime-introspection",
          confidence: "high",
          model: normalizeModelIdentity("ollama", model).normalizedModel,
          specificity: "exact",
          contextWindow,
          maxOutputTokens: null,
        },
      ]
    } catch (error) {
      this.options.logger.warn("Could not detect Ollama context window", {
        model,
        message: (error as Error).message,
      })
      return []
    }
  }

  private readContextWindow(body: {
    parameters?: string
    model_info?: Record<string, unknown>
  }): number | null {
    const numCtx = /^\s*num_ctx\s+(\d+)\s*$/m.exec(body.parameters ?? "")
    if (numCtx) {
      const parsed = Number.parseInt(numCtx[1], 10)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
    const contextLength = Object.entries(body.model_info ?? {}).find(
      ([key]) => key.endsWith(".context_length"),
    )?.[1]
    if (typeof contextLength === "number" && contextLength > 0) {
      return Math.floor(contextLength)
    }
    return null
  }

  supportsEmbeddings(): boolean {
    return true
  }

  /**
   * Ollama embeddings via `POST /api/embed`. Vectors are L2-normalized here so
   * cosine similarity is a dot product downstream.
   */
  async embed(input: EmbedRequest): Promise<EmbedResult> {
    let response: Response
    try {
      response = await this.fetchWithTimeout("/api/embed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: input.model, input: input.texts }),
      })
    } catch (error) {
      throw new EmbeddingProviderError(
        "transient",
        `Ollama embeddings request failed: ${(error as Error).message}`,
        null,
      )
    }
    if (!response.ok) {
      const status = response.status
      const transient = status === 408 || status === 429 || status >= 500
      throw new EmbeddingProviderError(
        transient ? "transient" : "permanent",
        `Ollama /api/embed returned ${status}`,
        status,
      )
    }

    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new EmbeddingProviderError(
        "invalid-response",
        "Ollama /api/embed returned a non-JSON body.",
        null,
      )
    }
    const raw = (body as { embeddings?: unknown } | null)?.embeddings
    if (
      !Array.isArray(raw) ||
      !raw.every((vector) => isValidEmbeddingVector(vector))
    ) {
      throw new EmbeddingProviderError(
        "invalid-response",
        "Ollama /api/embed returned an invalid embeddings payload.",
        null,
      )
    }
    const vectors = (raw as number[][]).map((vector) =>
      normalizeEmbedding(vector),
    )
    return {
      vectors,
      model: input.model,
      dimension: vectors[0]?.length ?? 0,
    }
  }

  async *generateStreaming(
    context: PromptContext,
    options?: GenerateOptions,
  ): AsyncIterable<StreamChunk> {
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(),
      this.options.streamingTimeoutMs,
    )

    const body: Record<string, unknown> = {
      model: options?.model ?? "llama3",
      messages: this.toOllamaMessages(context),
      stream: true,
      options: this.toOllamaOptions(options),
    }

    if (options?.tools && options.tools.length > 0) {
      body.tools = options.tools
    }

    try {
      const response = await fetch(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      })

      if (!response.ok) {
        const text = await response.text().catch(() => "")
        throw new ProviderError(
          "PROVIDER_GENERATION_FAILED",
          `Ollama /api/chat returned ${response.status}: ${text}`,
        )
      }

      const reader = response.body?.getReader()
      if (!reader) {
        throw new ProviderError(
          "PROVIDER_GENERATION_FAILED",
          "Ollama returned no response body.",
        )
      }

      const decoder = new TextDecoder()
      let buffer = ""

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""

        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed) continue

          try {
            const parsed = JSON.parse(trimmed) as {
              message?: {
                content?: string
                tool_calls?: Array<{
                  id?: string
                  function?: { name?: string; arguments?: unknown }
                }>
              }
              done?: boolean
              prompt_eval_count?: number
              eval_count?: number
              error?: string
            }

            if (parsed.error) {
              throw new ProviderError(
                "PROVIDER_GENERATION_FAILED",
                parsed.error,
              )
            }

            const content = parsed.message?.content ?? undefined
            const rawToolCalls = parsed.message?.tool_calls
            const toolCalls = rawToolCalls
              ?.map((tc, idx) => ({
                index: idx,
                id: tc.id,
                functionName: tc.function?.name,
                argumentsDelta:
                  typeof tc.function?.arguments === "string"
                    ? tc.function.arguments
                    : tc.function?.arguments !== undefined
                      ? JSON.stringify(tc.function.arguments)
                      : undefined,
              }))
              .filter(
                (tc) =>
                  tc.id !== undefined ||
                  tc.functionName !== undefined ||
                  tc.argumentsDelta !== undefined,
              )

            // `prompt_eval_cached_count` is a subset of `prompt_eval_count`,
            // so only the two totals are exposed.
            const usage =
              typeof parsed.prompt_eval_count === "number" &&
              Number.isFinite(parsed.prompt_eval_count) &&
              typeof parsed.eval_count === "number" &&
              Number.isFinite(parsed.eval_count)
                ? {
                    promptTokens: parsed.prompt_eval_count,
                    completionTokens: parsed.eval_count,
                  }
                : undefined

            if (
              content ||
              (toolCalls && toolCalls.length > 0) ||
              usage
            ) {
              yield {
                content,
                toolCalls:
                  toolCalls && toolCalls.length > 0 ? toolCalls : undefined,
                usage,
              }
            }
          } catch (error) {
            if (error instanceof ProviderError) throw error
          }
        }
      }
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        throw new ProviderTimeoutError(
          `Ollama streaming did not respond within ${this.options.streamingTimeoutMs}ms.`,
        )
      }
      if (error instanceof ProviderError) throw error
      throw new ProviderError(
        "PROVIDER_GENERATION_FAILED",
        `Ollama streaming failed: ${(error as Error).message}`,
      )
    } finally {
      clearTimeout(timer)
    }
  }
}

const isValidEmbeddingVector = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(
    (entry) => typeof entry === "number" && Number.isFinite(entry),
  )

const normalizeEmbedding = (vector: readonly number[]): number[] => {
  const norm = Math.sqrt(
    vector.reduce((sum, value) => sum + value * value, 0),
  )
  if (norm === 0) return vector.map(() => 0)
  return vector.map((value) => value / norm)
}
