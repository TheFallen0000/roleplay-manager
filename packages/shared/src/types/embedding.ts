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
  reindex: EmbeddingReindexStateDTO
}

export interface ConfigureEmbeddingInput {
  provider: ProviderId | null
  providerInstanceId: string | null
  models: EmbeddingModelsDTO
}

export interface ReindexEmbeddingsResultDTO {
  /** Memories re-embedded during this run (already valid rows do not count). */
  indexed: number
  /** Memories that still have no valid vector after the run. */
  missing: number
  /** Memories whose batch failed; counted per memory, not per batch. */
  failed: number
}
