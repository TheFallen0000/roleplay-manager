import type {
  ConfigureEmbeddingInput,
  EmbeddingModelsDTO,
} from "@workspace/shared/types/embedding"
import type { ProviderId } from "@workspace/shared/types/provider"

import { DomainError } from "../../../domain/errors"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import {
  EMBEDDING_MODEL_KEYS,
  EMBEDDING_SETTINGS_KEYS,
  isProviderId,
} from "../../services/embedding/embedding-config"
import {
  createIdleEmbeddingReindexState,
  EMBEDDING_REINDEX_STATE_KEY,
  serializeEmbeddingReindexState,
} from "../../services/embedding/embedding-reindex-state"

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

    const current = await this.settings.getMany([
      EMBEDDING_SETTINGS_KEYS.provider,
      EMBEDDING_SETTINGS_KEYS.providerInstanceId,
      EMBEDDING_SETTINGS_KEYS.modelOllama,
      EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible,
      EMBEDDING_SETTINGS_KEYS.dimension,
    ])

    const changed =
      provider !==
        (isProviderId(current[EMBEDDING_SETTINGS_KEYS.provider])
          ? current[EMBEDDING_SETTINGS_KEYS.provider]
          : null) ||
      instanceId !==
        (current[EMBEDDING_SETTINGS_KEYS.providerInstanceId] ?? "") ||
      (provider !== null &&
        models[activeModelKey(provider)] !==
          (current[EMBEDDING_MODEL_KEYS[provider]] ?? ""))

    const entries: Record<string, string> = {
      [EMBEDDING_SETTINGS_KEYS.provider]: provider ?? "",
      [EMBEDDING_SETTINGS_KEYS.providerInstanceId]: instanceId,
      [EMBEDDING_SETTINGS_KEYS.modelOllama]: models.ollama,
      [EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible]:
        models.openaiCompatible,
    }
    if (provider === null) {
      entries[EMBEDDING_SETTINGS_KEYS.modelOllama] = ""
      entries[EMBEDDING_SETTINGS_KEYS.modelOpenAICompatible] = ""
    }

    const activeModel =
      provider === null ? "" : models[activeModelKey(provider)]
    const disabledTarget = provider === null || activeModel === ""
    const pendingTarget =
      provider !== null && !disabledTarget && changed
        ? { provider, providerInstanceId: instanceId || null, model: activeModel }
        : null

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

    await this.settings.setMany(entries)
    if (pendingTarget) this.options.onTargetChanged?.(pendingTarget)
    else if (disabledTarget) this.options.onTargetCleared?.()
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
