import type {
  EmbeddingReindexErrorCode,
  EmbeddingReindexStatus,
  EmbeddingReindexTargetDTO,
  MessageRagReindexStateDTO,
} from "@workspace/shared/types/embedding"

import { isProviderId } from "./embedding-config"

/** Settings key for the persisted message RAG reindex state. */
export const MESSAGE_RAG_REINDEX_STATE_KEY = "message_rag_reindex_state"

const REINDEX_STATUSES: ReadonlySet<string> = new Set<
  EmbeddingReindexStatus
>(["idle", "pending", "running", "completed", "failed"])

const REINDEX_ERROR_CODES: ReadonlySet<string> = new Set<
  EmbeddingReindexErrorCode
>(["interrupted", "provider-unavailable", "unknown"])

export const createIdleMessageRagReindexState =
  (): MessageRagReindexStateDTO => ({
    status: "idle",
    target: null,
    startedAt: null,
    finishedAt: null,
    indexed: 0,
    failed: 0,
    missing: null,
    errorCode: null,
    limitReached: false,
  })

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0

const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string"

const readTarget = (
  value: unknown,
): EmbeddingReindexTargetDTO | null | false => {
  if (value === null) return null
  if (typeof value !== "object" || Array.isArray(value)) return false
  const target = value as Record<string, unknown>
  if (!isProviderId(target.provider)) return false
  if (!isNullableString(target.providerInstanceId)) return false
  if (typeof target.model !== "string" || target.model === "") return false
  return {
    provider: target.provider,
    providerInstanceId: target.providerInstanceId,
    model: target.model,
  }
}

const coerceState = (json: string): MessageRagReindexStateDTO | null => {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null
  }

  const candidate = value as Record<string, unknown>
  if (typeof candidate.status !== "string") return null
  if (!REINDEX_STATUSES.has(candidate.status)) return null
  if (!isNullableString(candidate.startedAt)) return null
  if (!isNullableString(candidate.finishedAt)) return null
  if (!isNonNegativeInteger(candidate.indexed)) return null
  if (!isNonNegativeInteger(candidate.failed)) return null
  if (
    candidate.missing !== null &&
    !isNonNegativeInteger(candidate.missing)
  ) {
    return null
  }
  if (
    candidate.errorCode !== null &&
    (typeof candidate.errorCode !== "string" ||
      !REINDEX_ERROR_CODES.has(candidate.errorCode))
  ) {
    return null
  }
  if (
    candidate.limitReached !== undefined &&
    typeof candidate.limitReached !== "boolean"
  ) {
    return null
  }
  const target = readTarget(candidate.target)
  if (target === false) return null

  return {
    status: candidate.status as EmbeddingReindexStatus,
    target,
    startedAt: candidate.startedAt,
    finishedAt: candidate.finishedAt,
    indexed: candidate.indexed,
    failed: candidate.failed,
    missing: candidate.missing as number | null,
    errorCode: candidate.errorCode as EmbeddingReindexErrorCode | null,
    limitReached: candidate.limitReached === true,
  }
}

/** Tolerant reader: `null`, invalid JSON or an unknown shape becomes idle. */
export const parseMessageRagReindexState = (
  json: string | null | undefined,
): MessageRagReindexStateDTO => {
  if (json === null || json === undefined) {
    return createIdleMessageRagReindexState()
  }
  return coerceState(json) ?? createIdleMessageRagReindexState()
}

/** Lets the resume path distinguish a corrupt value from a real idle state. */
export const isValidMessageRagReindexStateJson = (
  json: string | null | undefined,
): boolean => {
  if (json === null || json === undefined) return false
  return coerceState(json) !== null
}

/**
 * Emits exactly the DTO keys, in the documented order, so the persisted JSON
 * can never leak extra fields such as message text, vectors or API keys.
 */
export const serializeMessageRagReindexState = (
  state: MessageRagReindexStateDTO,
): string =>
  JSON.stringify({
    status: state.status,
    target: state.target
      ? {
          provider: state.target.provider,
          providerInstanceId: state.target.providerInstanceId,
          model: state.target.model,
        }
      : null,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    indexed: state.indexed,
    failed: state.failed,
    missing: state.missing,
    errorCode: state.errorCode,
    ...(state.limitReached === true ? { limitReached: true } : {}),
  })
