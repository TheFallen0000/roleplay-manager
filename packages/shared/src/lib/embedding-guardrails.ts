/**
 * Shared bounds and defaults for embedding retry and remote reindex guardrails.
 * Consumed by the backend validation/use cases and the frontend controls so the
 * limits cannot diverge.
 */
export const EMBEDDING_RETRY = {
  minMaxAttempts: 1,
  maxMaxAttempts: 5,
  defaultMaxAttempts: 3,
  enabledDefault: true,
} as const

export const EMBEDDING_REINDEX_REMOTE_LIMIT = {
  min: 1,
  max: 10000,
  default: 200,
} as const

const clampInteger = (
  value: number,
  min: number,
  max: number,
  fallback: number,
): number => {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

export const clampEmbeddingMaxAttempts = (value: number): number =>
  clampInteger(
    value,
    EMBEDDING_RETRY.minMaxAttempts,
    EMBEDDING_RETRY.maxMaxAttempts,
    EMBEDDING_RETRY.defaultMaxAttempts,
  )

export const clampRemoteReindexLimit = (value: number): number =>
  clampInteger(
    value,
    EMBEDDING_REINDEX_REMOTE_LIMIT.min,
    EMBEDDING_REINDEX_REMOTE_LIMIT.max,
    EMBEDDING_REINDEX_REMOTE_LIMIT.default,
  )
