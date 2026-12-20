import type {
  ConfigureEmbeddingInput,
  EmbeddingModelsDTO,
  EmbeddingTargetLocality,
} from "@workspace/shared/types/embedding"
import type { ProviderId } from "@workspace/shared/types/provider"
import {
  clampEmbeddingMaxAttempts,
  clampRemoteReindexLimit,
} from "@workspace/shared/lib/embedding-guardrails"
import { clampMessageRagRemoteLimit } from "@workspace/shared/lib/message-rag"

import {
  DomainError,
  RemoteMessageRagConfirmationRequiredError,
  RemoteReindexConfirmationRequiredError,
} from "../../../domain/errors"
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
  parseMessageRagEnabled,
} from "../../services/embedding/embedding-config"
import {
  createIdleEmbeddingReindexState,
  EMBEDDING_REINDEX_STATE_KEY,
  serializeEmbeddingReindexState,
} from "../../services/embedding/embedding-reindex-state"
import {
  createIdleMessageRagReindexState,
  MESSAGE_RAG_REINDEX_STATE_KEY,
  serializeMessageRagReindexState,
} from "../../services/embedding/message-rag-reindex-state"

export interface EmbeddingTargetChange {
  provider: ProviderId
  providerInstanceId: string | null
  model: string
}

export interface ConfigureEmbeddingOptions {
  /** Called after a new active target has been persisted. */
  onTargetChanged?: (target: EmbeddingTargetChange) => void
  /** Called when the target is cleared so an in-flight run stops. */
  onTargetCleared?: () => void
  /** Called when message RAG is explicitly disabled so its run stops. */
  onMessageRagDisabled?: () => void
  resolveLocality?: (
    config: EmbeddingRuntimeConfig | null,
  ) => Promise<EmbeddingTargetLocality | null>
  embeddingRepository?: Pick<EmbeddingRepository, "countStatusGlobal">
  messageEmbeddingRepository?: Pick<
    MessageEmbeddingRepository,
    "countStatusGlobal"
  >
}

/**
 * Persists the global embedding target. Changing provider, instance or the
 * active model invalidates the stored dimension and queues a background
 * reindex in the same write.
 */
export class ConfigureEmbeddingUseCase {
  constructor(
    private readonly settings: SettingsRepository,
    private readonly providerInstanceRepository: ProviderInstanceRepository,
    private readonly options: ConfigureEmbeddingOptions = {},
  ) {}

  async execute(input: ConfigureEmbeddingInput): Promise<void> {
    const provider: ProviderId | null = isProviderId(input.provider)
      ? input.provider
      : null
    const instanceId =
      provider === null ? "" : (input.providerInstanceId ?? "")

    if (provider !== null && instanceId) {
      const instance =
        await this.providerInstanceRepository.findById(instanceId)
      if (!instance || instance.kind !== provider) {
        throw new DomainError(
          "INVALID_EMBEDDING_INSTANCE",
          "The provider instance does not match the embedding provider.",
          400,
        )
      }
    }

    const models = normalizeModels(input.models)
    const persistedModels =
      provider === null
        ? { ollama: "", openaiCompatible: "" }
        : models

    const current = await this.settings.getMany([
      EMBEDDING_SETTINGS_KEYS.provider,
      EMBEDDING_SETTINGS_KEYS.providerInstanceId,
      EMBEDDING_SETTINGS_KEYS.modelOllama,
      EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible,
      EMBEDDING_SETTINGS_KEYS.dimension,
      MESSAGE_RAG_SETTINGS_KEYS.enabled,
    ])

    const storedProviderRaw = current[EMBEDDING_SETTINGS_KEYS.provider]
    const storedProvider = isProviderId(storedProviderRaw)
      ? storedProviderRaw
      : null
    const changed =
      provider !== storedProvider ||
      instanceId !==
        (current[EMBEDDING_SETTINGS_KEYS.providerInstanceId] ?? "") ||
      (provider !== null &&
        models[activeModelKey(provider)] !==
          (current[EMBEDDING_MODEL_KEYS[provider]] ?? ""))

    const targetFieldsDiffer =
      (provider ?? "") !== (storedProviderRaw ?? "") ||
      instanceId !==
        (current[EMBEDDING_SETTINGS_KEYS.providerInstanceId] ?? "") ||
      persistedModels.ollama !==
        (current[EMBEDDING_SETTINGS_KEYS.modelOllama] ?? "") ||
      persistedModels.openaiCompatible !==
        (current[EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible] ?? "")

    const activeModel =
      provider === null ? "" : persistedModels[activeModelKey(provider)]
    const disabledTarget = provider === null || activeModel === ""
    const pendingTarget =
      provider !== null && !disabledTarget && changed
        ? {
            provider,
            providerInstanceId: instanceId || null,
            model: activeModel,
          }
        : null

    const storedMessageRagEnabled = parseMessageRagEnabled(
      current[MESSAGE_RAG_SETTINGS_KEYS.enabled],
    )
    const requestedMessageRagEnabled = input.messageRag?.enabled
    const nextMessageRagEnabled =
      requestedMessageRagEnabled ?? storedMessageRagEnabled
    const messageRagActivated =
      requestedMessageRagEnabled === true && !storedMessageRagEnabled
    const messageRagDisabled = requestedMessageRagEnabled === false

    let cachedPendingLocality:
      | EmbeddingTargetLocality
      | null
      | undefined

    const resolveTargetLocality = async (target: {
      provider: ProviderId
      providerInstanceId: string | null
      model: string
    }): Promise<EmbeddingTargetLocality | null> => {
      if (!this.options.resolveLocality) return null
      return this.options.resolveLocality({
        provider: target.provider,
        providerInstanceId: target.providerInstanceId,
        model: target.model,
        dimension: null,
      })
    }

    const pendingTargetLocality = async (): Promise<
      EmbeddingTargetLocality | null
    > => {
      if (cachedPendingLocality === undefined) {
        cachedPendingLocality = pendingTarget
          ? await resolveTargetLocality(pendingTarget)
          : null
      }
      return cachedPendingLocality
    }

    if (pendingTarget && !input.confirmRemoteReindex) {
      const locality = await pendingTargetLocality()
      if (locality === "remote") {
        const status = this.options.embeddingRepository
          ? await this.options.embeddingRepository.countStatusGlobal({
              provider: pendingTarget.provider,
              model: pendingTarget.model,
              dimension: null,
            })
          : { indexed: 0, missing: 0 }
        throw new RemoteReindexConfirmationRequiredError(status.missing)
      }
    }

    const activeTargetForMessageRag =
      pendingTarget ??
      (!disabledTarget
        ? {
            provider: provider as ProviderId,
            providerInstanceId: instanceId || null,
            model: activeModel,
          }
        : null)
    if (
      activeTargetForMessageRag &&
      nextMessageRagEnabled &&
      !input.messageRag?.confirmRemoteMessageRag &&
      (pendingTarget !== null || messageRagActivated)
    ) {
      const locality = pendingTarget
        ? await pendingTargetLocality()
        : await resolveTargetLocality(activeTargetForMessageRag)
      if (locality === "remote") {
        const status = this.options.messageEmbeddingRepository
          ? await this.options.messageEmbeddingRepository.countStatusGlobal({
              provider: activeTargetForMessageRag.provider,
              model: activeTargetForMessageRag.model,
              dimension: null,
            })
          : { indexedMessages: 0, missingMessages: 0 }
        throw new RemoteMessageRagConfirmationRequiredError(
          status.missingMessages,
        )
      }
    }

    const entries: Record<string, string> = {}
    if (targetFieldsDiffer) {
      entries[EMBEDDING_SETTINGS_KEYS.provider] = provider ?? ""
      entries[EMBEDDING_SETTINGS_KEYS.providerInstanceId] = instanceId
      entries[EMBEDDING_SETTINGS_KEYS.modelOllama] =
        persistedModels.ollama
      entries[EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible] =
        persistedModels.openaiCompatible
    }

    if (input.retry?.enabled !== undefined) {
      entries[EMBEDDING_SETTINGS_KEYS.retryEnabled] = input.retry.enabled
        ? "true"
        : "false"
    }
    if (input.retry?.maxAttempts !== undefined) {
      entries[EMBEDDING_SETTINGS_KEYS.retryMaxAttempts] = String(
        clampEmbeddingMaxAttempts(input.retry.maxAttempts),
      )
    }
    if (input.remoteReindexLimit !== undefined) {
      entries[EMBEDDING_SETTINGS_KEYS.reindexRemoteLimit] = String(
        clampRemoteReindexLimit(input.remoteReindexLimit),
      )
    }
    if (requestedMessageRagEnabled !== undefined) {
      entries[MESSAGE_RAG_SETTINGS_KEYS.enabled] = requestedMessageRagEnabled
        ? "true"
        : "false"
    }
    if (input.messageRag?.remoteMessageLimit !== undefined) {
      entries[MESSAGE_RAG_SETTINGS_KEYS.remoteMessageLimit] = String(
        clampMessageRagRemoteLimit(input.messageRag.remoteMessageLimit),
      )
    }

    if (changed || disabledTarget) {
      entries[EMBEDDING_SETTINGS_KEYS.dimension] = ""
    }
    if (pendingTarget) {
      entries[EMBEDDING_REINDEX_STATE_KEY] = serializeEmbeddingReindexState({
        ...createIdleEmbeddingReindexState(),
        status: "pending",
        target: pendingTarget,
      })
    } else if (changed || disabledTarget) {
      entries[EMBEDDING_REINDEX_STATE_KEY] = serializeEmbeddingReindexState(
        createIdleEmbeddingReindexState(),
      )
    }

    if (pendingTarget && !messageRagDisabled) {
      entries[MESSAGE_RAG_REINDEX_STATE_KEY] = serializeMessageRagReindexState(
        {
          ...createIdleMessageRagReindexState(),
          status: "pending",
          target: pendingTarget,
        },
      )
    } else if (disabledTarget || messageRagDisabled) {
      entries[MESSAGE_RAG_REINDEX_STATE_KEY] = serializeMessageRagReindexState(
        createIdleMessageRagReindexState(),
      )
    }

    if (Object.keys(entries).length > 0) {
      await this.settings.setMany(entries)
    }
    if (pendingTarget) this.options.onTargetChanged?.(pendingTarget)
    else if (disabledTarget) this.options.onTargetCleared?.()
    if (messageRagDisabled) this.options.onMessageRagDisabled?.()
  }
}

const normalizeModels = (
  models: EmbeddingModelsDTO | undefined,
): Required<EmbeddingModelsDTO> => ({
  ollama: models?.ollama ?? "",
  openaiCompatible: models?.openaiCompatible ?? "",
})

const activeModelKey = (
  provider: ProviderId,
): keyof Required<EmbeddingModelsDTO> =>
  provider === "ollama" ? "ollama" : "openaiCompatible"
