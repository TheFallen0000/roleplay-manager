import type {
  EmbeddingConfigDTO,
  EmbeddingModelsDTO,
  EmbeddingTargetLocality,
  MessageRagReindexStateDTO,
} from "@workspace/shared/types/embedding"
import type { ProviderId } from "@workspace/shared/types/provider"

import type { EmbeddingRepository } from "../../../domain/ports/embedding.repository"
import type { MessageEmbeddingRepository } from "../../../domain/ports/message-embedding.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import type { EmbeddingRuntimeConfig } from "../../services/embedding/embedding-config"
import {
  EMBEDDING_MODEL_KEYS,
  EMBEDDING_SETTINGS_KEYS,
  MESSAGE_RAG_SETTINGS_KEYS,
  isProviderId,
  parseEmbeddingDimension,
  parseEmbeddingRemoteReindexLimit,
  parseMessageRagEnabled,
  parseMessageRagRemoteLimit,
  readEmbeddingRetryConfig,
} from "../../services/embedding/embedding-config"
import {
  EMBEDDING_REINDEX_STATE_KEY,
  parseEmbeddingReindexState,
} from "../../services/embedding/embedding-reindex-state"
import {
  MESSAGE_RAG_REINDEX_STATE_KEY,
  parseMessageRagReindexState,
} from "../../services/embedding/message-rag-reindex-state"

/**
 * Reads the global embedding configuration and the index status. The DTO never
 * carries the provider API key.
 */
export class GetEmbeddingConfigUseCase {
  constructor(
    private readonly settings: SettingsRepository,
    private readonly providerInstanceRepository: ProviderInstanceRepository,
    private readonly embeddingRepository: EmbeddingRepository,
    private readonly resolveLocality?: (
      config: EmbeddingRuntimeConfig,
    ) => Promise<EmbeddingTargetLocality | null>,
    private readonly messageEmbeddingRepository?: Pick<
      MessageEmbeddingRepository,
      "countStatusGlobal"
    >,
  ) {}

  async execute(): Promise<EmbeddingConfigDTO> {
    const stored = await this.settings.getMany([
      EMBEDDING_SETTINGS_KEYS.provider,
      EMBEDDING_SETTINGS_KEYS.providerInstanceId,
      EMBEDDING_SETTINGS_KEYS.modelOllama,
      EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible,
      EMBEDDING_SETTINGS_KEYS.dimension,
      EMBEDDING_SETTINGS_KEYS.retryEnabled,
      EMBEDDING_SETTINGS_KEYS.retryMaxAttempts,
      EMBEDDING_SETTINGS_KEYS.reindexRemoteLimit,
      EMBEDDING_REINDEX_STATE_KEY,
      MESSAGE_RAG_SETTINGS_KEYS.enabled,
      MESSAGE_RAG_SETTINGS_KEYS.remoteMessageLimit,
      MESSAGE_RAG_REINDEX_STATE_KEY,
    ])

    const providerRaw = stored[EMBEDDING_SETTINGS_KEYS.provider]
    const provider: ProviderId | null = isProviderId(providerRaw)
      ? providerRaw
      : null
    const models = readModels(stored)
    const providerInstanceId = normalizeInstance(
      stored[EMBEDDING_SETTINGS_KEYS.providerInstanceId],
    )
    const dimension = parseEmbeddingDimension(
      stored[EMBEDDING_SETTINGS_KEYS.dimension],
    )
    const retry = readEmbeddingRetryConfig(stored)
    const remoteReindexLimit = parseEmbeddingRemoteReindexLimit(
      stored[EMBEDDING_SETTINGS_KEYS.reindexRemoteLimit],
    )
    const reindex = parseEmbeddingReindexState(
      stored[EMBEDDING_REINDEX_STATE_KEY],
    )
    const messageRagEnabledFlag = parseMessageRagEnabled(
      stored[MESSAGE_RAG_SETTINGS_KEYS.enabled],
    )
    const remoteMessageLimit = parseMessageRagRemoteLimit(
      stored[MESSAGE_RAG_SETTINGS_KEYS.remoteMessageLimit],
    )
    const messageRagReindex = parseMessageRagReindexState(
      stored[MESSAGE_RAG_REINDEX_STATE_KEY],
    )

    const disabledMessageRag = (
      enabled: boolean,
    ): EmbeddingConfigDTO["messageRag"] => ({
      enabled,
      remoteMessageLimit,
      reindex: messageRagReindex,
      status: { indexedMessages: 0, missingMessages: 0 },
    })

    if (!provider) {
      return {
        provider: null,
        providerInstanceId,
        models,
        hasApiKey: false,
        enabled: false,
        dimension,
        status: { indexed: 0, missing: 0 },
        targetLocality: null,
        retry,
        remoteReindexLimit,
        reindex,
        messageRag: disabledMessageRag(false),
      }
    }

    const model = models[
      provider === "ollama" ? "ollama" : "openaiCompatible"
    ]
    const hasApiKey = await this.resolveHasApiKey(
      provider,
      providerInstanceId,
    )

    if (!model) {
      return {
        provider,
        providerInstanceId,
        models,
        hasApiKey,
        enabled: false,
        dimension,
        status: { indexed: 0, missing: 0 },
        targetLocality: null,
        retry,
        remoteReindexLimit,
        reindex,
        messageRag: disabledMessageRag(false),
      }
    }

    const targetLocality = this.resolveLocality
      ? await this.resolveLocality({
          provider,
          providerInstanceId,
          model,
          dimension,
          retry,
        })
      : null

    const status = await this.embeddingRepository.countStatusGlobal({
      provider,
      model,
      dimension,
    })
    const messageRag = await this.buildMessageRag(
      provider,
      model,
      dimension,
      messageRagEnabledFlag,
      remoteMessageLimit,
      messageRagReindex,
    )
    return {
      provider,
      providerInstanceId,
      models,
      hasApiKey,
      enabled: true,
      dimension,
      status,
      targetLocality,
      retry,
      remoteReindexLimit,
      reindex,
      messageRag,
    }
  }

  private async buildMessageRag(
    provider: ProviderId,
    model: string,
    dimension: number | null,
    enabledFlag: boolean,
    remoteMessageLimit: number,
    reindex: MessageRagReindexStateDTO,
  ): Promise<EmbeddingConfigDTO["messageRag"]> {
    if (!enabledFlag) {
      return {
        enabled: false,
        remoteMessageLimit,
        reindex,
        status: { indexedMessages: 0, missingMessages: 0 },
      }
    }
    const status = this.messageEmbeddingRepository
      ? await this.messageEmbeddingRepository.countStatusGlobal({
          provider,
          model,
          dimension,
        })
      : { indexedMessages: 0, missingMessages: 0 }
    return {
      enabled: true,
      remoteMessageLimit,
      reindex,
      status,
    }
  }

  private async resolveHasApiKey(
    provider: ProviderId,
    providerInstanceId: string | null,
  ): Promise<boolean> {
    if (providerInstanceId) {
      const instance =
        await this.providerInstanceRepository.findById(providerInstanceId)
      return instance?.hasApiKey ?? false
    }
    if (provider !== "openai-compatible") return false
    const apiKey = await this.settings.get(
      "provider_openai_compatible_api_key",
    )
    return apiKey !== null && apiKey.trim() !== ""
  }
}

const normalizeInstance = (value: string | null | undefined): string | null =>
  value && value !== "" ? value : null

const readModels = (
  stored: Record<string, string | null>,
): EmbeddingModelsDTO => {
  const models: EmbeddingModelsDTO = {}
  const ollama = stored[EMBEDDING_MODEL_KEYS.ollama]
  const openaiCompatible =
    stored[EMBEDDING_MODEL_KEYS["openai-compatible"]]
  if (ollama) models.ollama = ollama
  if (openaiCompatible) models.openaiCompatible = openaiCompatible
  return models
}
