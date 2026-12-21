import type { ProviderId } from "./provider"

/** Input for the optional `ProviderPort.embed` capability. */
export interface EmbedRequest {
  texts: string[]
  model: string
}

/** Provider response with one vector per input text. */
export interface EmbedResult {
  vectors: number[][]
  model: string
  dimension: number
}

export interface EmbeddingIndexStatusDTO {
  indexed: number
  missing: number
}

export type EmbeddingReindexStatus =
  | "idle"
  | "pending"
  | "running"
  | "completed"
  | "failed"

export type EmbeddingReindexErrorCode =
  | "interrupted"
  | "provider-unavailable"
  | "unknown"

export type EmbeddingTargetLocality = "local" | "remote"

export interface EmbeddingRetryConfig {
  enabled: boolean
  maxAttempts: number
}

export interface EmbeddingRetryInput {
  enabled?: boolean
  maxAttempts?: number
}

export interface EmbeddingReindexTargetDTO {
  provider: ProviderId
  providerInstanceId: string | null
  model: string
}

/** Persisted state of the background reindex. It never carries text or vectors. */
export interface EmbeddingReindexStateDTO {
  status: EmbeddingReindexStatus
  target: EmbeddingReindexTargetDTO | null
  startedAt: string | null
  finishedAt: string | null
  indexed: number
  failed: number
  /** Memories without a valid vector when the run finished; null while running. */
  missing: number | null
  errorCode: EmbeddingReindexErrorCode | null
  /** True when a remote run stopped at the per-run memory limit. Omitted unless true. */
  limitReached?: boolean
}

/** Persisted state of the background message RAG reindex; counts are messages. */
export interface MessageRagReindexStateDTO {
  status: EmbeddingReindexStatus
  target: EmbeddingReindexTargetDTO | null
  startedAt: string | null
  finishedAt: string | null
  indexed: number
  failed: number
  /** Messages without a valid index when the run finished; null while running. */
  missing: number | null
  errorCode: EmbeddingReindexErrorCode | null
  /** True when a remote run stopped at the per-run message limit. Omitted unless true. */
  limitReached?: boolean
}

/** Per-provider embedding model slots; empty slots are omitted. */
export interface EmbeddingModelsDTO {
  ollama?: string
  openaiCompatible?: string
}

/**
 * Public embedding configuration. It never carries the provider API key: the
 * UI only learns whether one is stored through `hasApiKey`.
 */
export interface EmbeddingConfigDTO {
  provider: ProviderId | null
  providerInstanceId: string | null
  models: EmbeddingModelsDTO
  hasApiKey: boolean
  enabled: boolean
  dimension: number | null
  status: EmbeddingIndexStatusDTO
  /** Effective target locality; null when embeddings are disabled or incomplete. */
  targetLocality: EmbeddingTargetLocality | null
  /** Effective retry policy (defaults when unset or corrupt). */
  retry: EmbeddingRetryConfig
  /** Effective per-run memory limit for remote reindexes. */
  remoteReindexLimit: number
  reindex: EmbeddingReindexStateDTO
  /** Message RAG configuration, effective state and index health. */
  messageRag: {
    enabled: boolean
    remoteMessageLimit: number
    reindex: MessageRagReindexStateDTO
    status: {
      indexedMessages: number
      missingMessages: number
    }
  }
}

export interface ConfigureEmbeddingInput {
  provider: ProviderId | null
  providerInstanceId: string | null
  models: EmbeddingModelsDTO
  retry?: EmbeddingRetryInput
  remoteReindexLimit?: number
  confirmRemoteReindex?: boolean
  messageRag?: {
    enabled?: boolean
    remoteMessageLimit?: number
    confirmRemoteMessageRag?: boolean
  }
}

export interface ReindexEmbeddingsResultDTO {
  /** Memories re-embedded during this run (already valid rows do not count). */
  indexed: number
  /** Memories that still have no valid vector after the run. */
  missing: number
  /** Memories whose batch failed; counted per memory, not per batch. */
  failed: number
  /** True when a remote run stopped at the per-run memory limit. */
  limitReached?: boolean
}

export interface ReindexMessageRagResultDTO {
  /** Messages re-embedded during this run; counts are messages, not chunks. */
  indexed: number
  /** Messages that still have no valid index after the run. */
  missing: number
  /** Messages whose batch failed; counted per message. */
  failed: number
  /** True when a remote run stopped at the per-run message limit. */
  limitReached?: boolean
}
