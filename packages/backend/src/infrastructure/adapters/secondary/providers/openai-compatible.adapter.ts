import OpenAI from "openai"

import type { CapabilityClaim } from "@workspace/shared/types/model-capabilities"
import type { EmbedRequest, EmbedResult } from "@workspace/shared/types/embedding"
import { normalizeModelIdentity } from "@workspace/shared/lib/model-capabilities"
import type {
  ProviderModel,
  ProviderStatus,
} from "@workspace/shared/types/provider"

import {
  ProviderError,
  ProviderTimeoutError,
} from "../../primary/middlewares/error-handler"
import { EmbeddingProviderError } from "../../../../domain/errors"
import type { Logger } from "../../../../domain/ports/logger.port"
import type { ProviderPort } from "../../../../domain/ports/provider.port"
import type { GenerateOptions, PromptContext, StreamChunk } from "../../../../domain/value-objects/prompt-context"

export interface OpenAICompatibleAdapterOptions {
  baseUrl: string
  apiKey: string | null
  timeoutMs: number
  streamingTimeoutMs: number
  logger: Logger
}

/**
 * Adapter for any provider exposing the OpenAI API
 * (LM Studio, vLLM, Text Generation WebUI, OpenAI, Groq, etc.).
 *
 * Plain `fetch` is used for `listModels()` and `validateConnection()`
 * (the openai SDK does not expose the raw response correctly in v4.x).
 * Generation still uses `client.chat.completions.create` for streaming,
 * where the SDK is reliable.
 */
export class OpenAICompatibleAdapter implements ProviderPort {
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly client: OpenAI
  /** Cleared after the server rejects `stream_options.include_usage` once. */
  private includeUsageSupported = true

  constructor(private readonly options: OpenAICompatibleAdapterOptions) {
    this.baseUrl = this.normalizeBaseUrl(options.baseUrl, options.logger)
    this.apiKey = options.apiKey ?? "not-required"
    this.client = new OpenAI({
      baseURL: this.baseUrl,
      apiKey: this.apiKey,
      timeout: options.timeoutMs,
      maxRetries: 0,
    })
  }

  private normalizeBaseUrl(url: string, logger: Logger): string {
    const trimmed = url.replace(/\/+$/, "")
    if (!/\/v1$/.test(trimmed)) {
      const normalized = `${trimmed}/v1`
      logger.info("OpenAI-compatible base URL does not end with /v1; appending it", {
        original: url,
        normalized,
      })
      return normalized
    }
    return trimmed
  }

  private async fetchWithTimeout(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs)
    const url = `${this.baseUrl}${path}`
    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
          ...init.headers,
        },
      })
      return response
    } finally {
      clearTimeout(timeout)
    }
  }

  async validateConnection(): Promise<ProviderStatus> {
    try {
      const response = await this.fetchWithTimeout("/models")
      return response.ok ? "available" : "unavailable"
    } catch (error) {
      return this.translateToUnavailable(error)
    }
  }

  async listModels(): Promise<{
    models: ProviderModel[]
    manualEntryRequired: boolean
  }> {
    try {
      const response = await this.fetchWithTimeout("/models")
      if (!response.ok) {
        const status = response.status
        if (status === 404 || status === 405 || status === 501) {
          this.options.logger.info(
            "Provider does not expose /v1/models; falling back to manual entry",
            { status },
          )
          return { models: [], manualEntryRequired: true }
        }
        throw new ProviderError(
          "PROVIDER_CONNECTION_FAILED",
          `Failed to list OpenAI-compatible models: HTTP ${status}`,
        )
      }
      const body = (await response.json()) as Record<string, unknown>
      const raw = (body.data ?? body.models ?? []) as Array<unknown>
      const models: ProviderModel[] = raw.map((m) => {
        if (typeof m === "string") {
          return { id: m, name: m }
        }
        const obj = m as Record<string, string>
        const id = obj.id ?? obj.key ?? obj.name ?? obj.display_name
        if (!id) {
          this.options.logger.warn("OpenAI-compatible model entry missing identifier", { entry: m })
          return { id: String(m), name: String(m) }
        }
        const name = obj.display_name ?? obj.name ?? id
        return { id, name }
      })
      return { models, manualEntryRequired: false }
    } catch (error) {
      const status = this.errorStatus(error)
      if (status === 404 || status === 405 || status === 501) {
        this.options.logger.info(
          "Provider does not expose /v1/models; falling back to manual entry",
          { status },
        )
        return { models: [], manualEntryRequired: true }
      }
      if (error instanceof ProviderError) throw error
      if (error instanceof ProviderTimeoutError) throw error
      throw new ProviderError(
        "PROVIDER_CONNECTION_FAILED",
        `Failed to list OpenAI-compatible models: ${(error as Error).message}`,
      )
    }
  }

  /**
   * Opportunistic capability probe. vLLM and some servers expose
   * `max_model_len`/`context_length` per model; OpenRouter publishes the
   * catalog shape (`context_length` + `top_provider.max_completion_tokens`).
   * When the server exposes neither, no claim is emitted and the resolver
   * falls back to the curated table.
   */
  async resolveCapabilities(model: string): Promise<CapabilityClaim[]> {
    try {
      const response = await this.fetchWithTimeout("/models", { method: "GET" })
      if (!response.ok) {
        this.options.logger.warn(
          "OpenAI-compatible /v1/models returned non-OK status",
          { model, status: response.status },
        )
        return []
      }
      const body = (await response.json()) as Record<string, unknown>
      const raw = (body.data ?? body.models ?? []) as Array<unknown>
      const entry = raw.find((candidate) => this.matchesModel(candidate, model))
      if (typeof entry !== "object" || entry === null) return []
      const record = entry as Record<string, unknown>
      const normalizedModel =
        normalizeModelIdentity("openai-compatible", model).normalizedModel

      if (this.isOpenRouter()) {
        const topProvider = record.top_provider
        const maxOutputTokens = this.readPositiveNumber(
          typeof topProvider === "object" && topProvider !== null
            ? (topProvider as Record<string, unknown>).max_completion_tokens
            : undefined,
        )
        const contextWindow = this.readPositiveNumber(record.context_length)
        if (contextWindow === null && maxOutputTokens === null) return []
        return [
          {
            source: "provider-api",
            confidence: "medium",
            model: normalizedModel,
            specificity: "exact",
            contextWindow,
            maxOutputTokens,
          },
        ]
      }

      const contextWindow =
        this.readPositiveNumber(record.max_model_len) ??
        this.readPositiveNumber(record.context_length)
      if (contextWindow === null) return []
      return [
        {
          source: "runtime-introspection",
          confidence: "high",
          model: normalizedModel,
          specificity: "exact",
          contextWindow,
          maxOutputTokens: null,
        },
      ]
    } catch (error) {
      this.options.logger.warn(
        "Could not read OpenAI-compatible model capabilities",
        { model, message: (error as Error).message },
      )
      return []
    }
  }

  private isOpenRouter(): boolean {
    return this.baseUrl.includes("openrouter.ai")
  }

  private matchesModel(candidate: unknown, model: string): boolean {
    const candidateId =
      typeof candidate === "string"
        ? candidate
        : typeof candidate === "object" && candidate !== null
          ? (candidate as Record<string, unknown>).id
          : undefined
    if (typeof candidateId !== "string") return false
    return (
      normalizeModelIdentity("openai-compatible", candidateId).normalizedModel ===
      normalizeModelIdentity("openai-compatible", model).normalizedModel
    )
  }

  private readPositiveNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : null
  }

  private translateToUnavailable(error: unknown): ProviderStatus {
    if (error instanceof ProviderTimeoutError) {
      this.options.logger.warn("OpenAI-compatible timed out")
      return "unavailable"
    }
    this.options.logger.warn(
      "OpenAI-compatible connection failed",
      { message: (error as Error).message },
    )
    return "unavailable"
  }

  private errorStatus(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null) return undefined
    const e = error as { status?: number; response?: { status?: number } }
    return e.status ?? e.response?.status
  }

  supportsEmbeddings(): boolean {
    return true
  }

  /**
   * OpenAI-compatible embeddings via the SDK (`/v1/embeddings`). Vectors are
   * L2-normalized here so cosine similarity is a dot product downstream.
   */
  async embed(input: EmbedRequest): Promise<EmbedResult> {
    try {
      const response = await this.client.embeddings.create({
        model: input.model,
        input: input.texts,
      })
      const data = (response as { data?: unknown } | null)?.data
      if (
        !Array.isArray(data) ||
        data.length !== input.texts.length ||
        !data.every((entry) => {
          const embedding =
            typeof entry === "object" && entry !== null
              ? (entry as { embedding?: unknown }).embedding
              : undefined
          return isValidEmbeddingVector(embedding)
        })
      ) {
        throw new EmbeddingProviderError(
          "invalid-response",
          "OpenAI-compatible embeddings returned an invalid payload.",
          null,
        )
      }
      const vectors = data.map((entry) =>
        normalizeEmbedding(
          (entry as { embedding: number[] }).embedding,
        ),
      )
      return {
        vectors,
        model: input.model,
        dimension: vectors[0]?.length ?? 0,
      }
    } catch (error) {
      if (error instanceof EmbeddingProviderError) throw error
      throw this.translateEmbeddingError(error)
    }
  }

  private translateEmbeddingError(error: unknown): EmbeddingProviderError {
    const message = `OpenAI-compatible embeddings failed: ${(error as Error)?.message ?? "unknown error"}`
    const errorClasses = OpenAI as unknown as Record<string, unknown>
    const isInstanceOf = (name: string): boolean => {
      const ErrorClass = errorClasses[name]
      return (
        typeof ErrorClass === "function" &&
        error instanceof (ErrorClass as new (...args: never[]) => Error)
      )
    }
    const status = this.errorStatus(error)

    if (
      isInstanceOf("APIConnectionTimeoutError") ||
      isInstanceOf("APIConnectionError")
    ) {
      return new EmbeddingProviderError("transient", message, null)
    }
    if (isInstanceOf("RateLimitError")) {
      return new EmbeddingProviderError("transient", message, status ?? 429)
    }
    if (isInstanceOf("InternalServerError")) {
      return new EmbeddingProviderError("transient", message, status ?? null)
    }
    if (
      isInstanceOf("BadRequestError") ||
      isInstanceOf("AuthenticationError") ||
      isInstanceOf("PermissionDeniedError") ||
      isInstanceOf("NotFoundError")
    ) {
      return new EmbeddingProviderError("permanent", message, status ?? null)
    }
    if (typeof status === "number") {
      const transient = status === 408 || status === 429 || status >= 500
      return new EmbeddingProviderError(
        transient ? "transient" : "permanent",
        message,
        status,
      )
    }
    return new EmbeddingProviderError("permanent", message, null)
  }

  async *generateStreaming(
    context: PromptContext,
    options?: GenerateOptions,
  ): AsyncIterable<StreamChunk> {
    const model = options?.model ?? "gpt-4o-mini"

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: context.systemPrompt },
      ...context.messages,
    ]

    const hasTools = !!(options?.tools && options.tools.length > 0)

    const request = {
      model: model as string,
      messages,
      stream: true as const,
      temperature: options?.temperature,
      max_tokens: options?.maxTokens,
      top_p: options?.topP,
      frequency_penalty: options?.frequencyPenalty,
      presence_penalty: options?.presencePenalty,
      stop: options?.stopSequences,
      ...(hasTools
        ? { tools: options!.tools, tool_choice: options!.toolChoice ?? "auto" }
        : {}),
    }

    try {
      let stream: unknown
      if (this.includeUsageSupported) {
        try {
          stream = await this.client.chat.completions.create({
            ...request,
            stream_options: { include_usage: true },
          })
        } catch (error) {
          if (!this.isStreamOptionsRejection(error)) throw error
          // Some OpenAI-compatible servers do not understand the parameter:
          // retry once without it. Only cache the loss when the retry resolves,
          // so a wrong base URL (404 on both attempts) does not poison it.
          stream = await this.client.chat.completions.create(request)
          this.includeUsageSupported = false
        }
      } else {
        stream = await this.client.chat.completions.create(request)
      }

      for await (const chunk of stream as AsyncIterable<{
        choices?: Array<{
          delta?: {
            content?: string | null
            tool_calls?: Array<{
              index: number
              id?: string
              function?: { name?: string; arguments?: string }
            }>
          }
        }>
        usage?: {
          prompt_tokens?: number
          completion_tokens?: number
        }
      }>) {
        const usage =
          typeof chunk.usage?.prompt_tokens === "number" &&
          Number.isFinite(chunk.usage.prompt_tokens) &&
          typeof chunk.usage?.completion_tokens === "number" &&
          Number.isFinite(chunk.usage.completion_tokens)
            ? {
                promptTokens: chunk.usage.prompt_tokens,
                completionTokens: chunk.usage.completion_tokens,
              }
            : undefined

        const choice = chunk.choices?.[0]
        const delta = choice?.delta
        const content = delta?.content ?? undefined
        const toolCallDeltas = delta?.tool_calls?.map((tc) => ({
          index: tc.index,
          id: tc.id,
          functionName: tc.function?.name,
          argumentsDelta: tc.function?.arguments,
        }))

        if (content || (toolCallDeltas && toolCallDeltas.length > 0)) {
          yield {
            content,
            toolCalls: toolCallDeltas && toolCallDeltas.length > 0 ? toolCallDeltas : undefined,
            ...(usage ? { usage } : {}),
          }
        } else if (usage) {
          // The final usage chunk has no choices/delta; it must not be dropped.
          yield { usage }
        }
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error
      const message = (error as Error).message
      const status = this.errorStatus(error)
      if (status === 404) {
        this.options.logger.error(
          "OpenAI-compatible chat completions endpoint returned 404. " +
          "Verify the base URL points to the root of the OpenAI-compatible API " +
          "(e.g. http://localhost:1234/v1) and that the path ends with /v1.",
          undefined,
          { baseUrl: this.baseUrl, status },
        )
        throw new ProviderError(
          "PROVIDER_CONNECTION_FAILED",
          `Chat completions endpoint returned 404. ` +
          `Verify the base URL is correct: "${this.baseUrl}". ` +
          `Expected format: http://host:port/v1, received: http://host:port${this.baseUrl.match(/\/\/[^/]+(.+)/)?.[1] ?? ""}`,
        )
      }
      throw new ProviderError(
        "PROVIDER_GENERATION_FAILED",
        `OpenAI-compatible streaming failed: ${message}`,
      )
    }
  }

  private isStreamOptionsRejection(error: unknown): boolean {
    const status = this.errorStatus(error)
    if (
      status === 400 ||
      status === 404 ||
      status === 422 ||
      status === 501
    ) {
      return true
    }
    const message = (error as Error | undefined)?.message?.toLowerCase() ?? ""
    return message.includes("stream_options") || message.includes("include_usage")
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
