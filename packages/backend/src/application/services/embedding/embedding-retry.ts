import { EmbeddingProviderError } from "../../../domain/errors"

export type EmbeddingRetryProfile = "reindex" | "interactive"

export interface EmbeddingRetryPolicy {
  baseDelayMs: number
  maxDelayMs: number
  deadlineMs: number | null
  retryOnTimeout: boolean
}

export const EMBEDDING_RETRY_PROFILES: Record<
  EmbeddingRetryProfile,
  EmbeddingRetryPolicy
> = {
  reindex: {
    baseDelayMs: 500,
    maxDelayMs: 5000,
    deadlineMs: null,
    retryOnTimeout: true,
  },
  interactive: {
    baseDelayMs: 250,
    maxDelayMs: 5000,
    deadlineMs: 2000,
    retryOnTimeout: false,
  },
}

export const isRetryableEmbeddingError = (error: unknown): boolean =>
  error instanceof EmbeddingProviderError && error.kind === "transient"

export const isRetryableEmbeddingErrorForProfile = (
  error: unknown,
  profile: EmbeddingRetryProfile,
): boolean => {
  if (!isRetryableEmbeddingError(error)) return false
  const policy = EMBEDDING_RETRY_PROFILES[profile]
  if (
    !policy.retryOnTimeout &&
    error instanceof EmbeddingProviderError &&
    error.httpStatus === null
  ) {
    return false
  }
  return true
}

export const computeEmbeddingRetryDelay = (
  profile: EmbeddingRetryProfile,
  failedAttempt: number,
  random: () => number,
): number => {
  const policy = EMBEDDING_RETRY_PROFILES[profile]
  const exponential = policy.baseDelayMs * 2 ** Math.max(0, failedAttempt - 1)
  const capped = Math.min(policy.maxDelayMs, exponential)
  // Neutral at random()=0.5 so tests can assert exact exponential delays.
  const jittered = Math.round(capped * (0.5 + random()))
  return Math.min(policy.maxDelayMs, jittered)
}
