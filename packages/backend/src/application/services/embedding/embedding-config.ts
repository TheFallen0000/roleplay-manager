import type { EmbeddingRetryConfig } from "@workspace/shared/types/embedding"
import type { ProviderId } from "@workspace/shared/types/provider"
import {
  EMBEDDING_REINDEX_REMOTE_LIMIT,
  EMBEDDING_RETRY,
  clampEmbeddingMaxAttempts,
  clampRemoteReindexLimit,
} from "@workspace/shared/lib/embedding-guardrails"
import {
  MESSAGE_RAG_REMOTE_LIMIT,
  clampMessageRagRemoteLimit,
} from "@workspace/shared/lib/message-rag"

import type { SettingsRepository } from "../../../domain/ports/settings.repository"

export interface EmbeddingRuntimeConfig {
  /** Provider id; validated lazily by the embedding service. */
  provider: string
  providerInstanceId: string | null
  model: string
  dimension: number | null
  retry?: EmbeddingRetryConfig
}

export const EMBEDDING_SETTINGS_KEYS = {
  provider: "embeddings_provider",
  providerInstanceId: "embeddings_provider_instance_id",
  modelOllama: "embeddings_model_ollama",
  modelOpenAICompatible: "embeddings_model_openai_compatible",
  dimension: "embeddings_dimension",
  retryEnabled: "embeddings_retry_enabled",
  retryMaxAttempts: "embeddings_retry_max_attempts",
  reindexRemoteLimit: "embeddings_reindex_remote_limit",
} as const

export const EMBEDDING_MODEL_KEYS: Record<ProviderId, string> = {
  ollama: EMBEDDING_SETTINGS_KEYS.modelOllama,
  "openai-compatible": EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible,
}

export const MESSAGE_RAG_SETTINGS_KEYS = {
  enabled: "embeddings_message_rag_enabled",
  remoteMessageLimit: "embeddings_message_rag_remote_limit",
} as const

export const isProviderId = (value: unknown): value is ProviderId =>
  value === "ollama" || value === "openai-compatible"

export const parseEmbeddingDimension = (
  value: string | null | undefined,
): number | null => {
  if (value === null || value === undefined || value.trim() === "") return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export const parseEmbeddingRetryEnabled = (
  value: string | null | undefined,
): boolean => {
  if (value === null || value === undefined) return EMBEDDING_RETRY.enabledDefault
  const normalized = value.trim().toLowerCase()
  if (normalized === "true") return true
  if (normalized === "false") return false
  return EMBEDDING_RETRY.enabledDefault
}

const parseStoredInteger = (
  value: string | null | undefined,
): number | null => {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  if (!/^-?\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export const parseEmbeddingRetryMaxAttempts = (
  value: string | null | undefined,
): number => {
  const parsed = parseStoredInteger(value)
  return parsed === null
    ? EMBEDDING_RETRY.defaultMaxAttempts
    : clampEmbeddingMaxAttempts(parsed)
}

export const parseEmbeddingRemoteReindexLimit = (
  value: string | null | undefined,
): number => {
  const parsed = parseStoredInteger(value)
  return parsed === null
    ? EMBEDDING_REINDEX_REMOTE_LIMIT.default
    : clampRemoteReindexLimit(parsed)
}

export const parseMessageRagEnabled = (
  value: string | null | undefined,
): boolean => {
  if (value === null || value === undefined) return false
  const normalized = value.trim().toLowerCase()
  return normalized === "true"
}

export const parseMessageRagRemoteLimit = (
  value: string | null | undefined,
): number => {
  const parsed = parseStoredInteger(value)
  return parsed === null
    ? MESSAGE_RAG_REMOTE_LIMIT.default
    : clampMessageRagRemoteLimit(parsed)
}

export const readEmbeddingRetryConfig = (
  stored: Record<string, string | null | undefined>,
): EmbeddingRetryConfig => ({
  enabled: parseEmbeddingRetryEnabled(
    stored[EMBEDDING_SETTINGS_KEYS.retryEnabled],
  ),
  maxAttempts: parseEmbeddingRetryMaxAttempts(
    stored[EMBEDDING_SETTINGS_KEYS.retryMaxAttempts],
  ),
})

/**
 * Reads the active embedding target from `settings`. Returns `null` when the
 * feature is disabled or incomplete: in that case retrieval stays lexical and
 * reindexing is a no-op.
 */
export const resolveEmbeddingConfig = async (
  settings: SettingsRepository,
): Promise<EmbeddingRuntimeConfig | null> => {
  const stored = await settings.getMany([
    EMBEDDING_SETTINGS_KEYS.provider,
    EMBEDDING_SETTINGS_KEYS.providerInstanceId,
    EMBEDDING_SETTINGS_KEYS.modelOllama,
    EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible,
    EMBEDDING_SETTINGS_KEYS.dimension,
    EMBEDDING_SETTINGS_KEYS.retryEnabled,
    EMBEDDING_SETTINGS_KEYS.retryMaxAttempts,
  ])

  const providerRaw = stored[EMBEDDING_SETTINGS_KEYS.provider]
  if (!isProviderId(providerRaw)) return null

  const model =
    stored[EMBEDDING_MODEL_KEYS[providerRaw]]?.trim() ?? ""
  if (!model) return null

  const instanceRaw = stored[EMBEDDING_SETTINGS_KEYS.providerInstanceId]
  return {
    provider: providerRaw,
    providerInstanceId: instanceRaw && instanceRaw !== "" ? instanceRaw : null,
    model,
    dimension: parseEmbeddingDimension(
      stored[EMBEDDING_SETTINGS_KEYS.dimension],
    ),
    retry: readEmbeddingRetryConfig(stored),
  }
}
