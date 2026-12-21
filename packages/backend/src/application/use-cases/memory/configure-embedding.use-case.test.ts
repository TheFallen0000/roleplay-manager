import { describe, expect, it, vi } from "vitest"

import type { EmbeddingReindexStateDTO } from "@workspace/shared/types/embedding"

import type { EmbeddingRepository } from "../../../domain/ports/embedding.repository"
import type { ProviderInstanceRecord, ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import type { MessageEmbeddingRepository } from "../../../domain/ports/message-embedding.repository"
import { ConfigureEmbeddingUseCase } from "./configure-embedding.use-case"

const now = "2026-11-21T12:00:00.000Z"
const REINDEX_STATE_KEY = "embeddings_reindex_state"
const MESSAGE_RAG_FLAG_KEY = "embeddings_message_rag_enabled"
const MESSAGE_RAG_STATE_KEY = "message_rag_reindex_state"

const IDLE_STATE: EmbeddingReindexStateDTO = {
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
}

const buildInstance = (
  id: string,
  kind: "ollama" | "openai-compatible",
): ProviderInstanceRecord => ({
  id,
  kind,
  name: id,
  url: "http://localhost:1234/v1",
  hasApiKey: false,
  apiKey: null,
  createdAt: now,
  updatedAt: now,
})

const buildSettings = (
  stored: Record<string, string | null> = {},
): SettingsRepository => {
  const values = new Map<string, string | null>(Object.entries(stored))
  const settings: SettingsRepository = {
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    getMany: vi.fn(async (keys: string[]) =>
      Object.fromEntries(keys.map((key) => [key, values.get(key) ?? null])),
    ),
    set: vi.fn(async (key: string, value: string) => {
      values.set(key, value)
    }),
    setMany: vi.fn(async (entries: Record<string, string>) => {
      for (const [key, value] of Object.entries(entries)) {
        values.set(key, value)
      }
    }),
  }
  return settings
}

const buildInstanceRepository = (
  instances: Record<string, ProviderInstanceRecord> = {
    "inst-1": buildInstance("inst-1", "openai-compatible"),
    "inst-2": buildInstance("inst-2", "openai-compatible"),
    "inst-ollama": buildInstance("inst-ollama", "ollama"),
  },
): ProviderInstanceRepository => ({
  list: vi.fn(async () => Object.values(instances)),
  findById: vi.fn(async (id) => instances[id] ?? null),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(async () => {}),
})

const buildUseCase = (
  settings: SettingsRepository,
  instanceRepository = buildInstanceRepository(),
  options: {
    onTargetChanged?: (target: {
      provider: "ollama" | "openai-compatible"
      providerInstanceId: string | null
      model: string
    }) => void
    onTargetCleared?: () => void
    resolveLocality?: () => Promise<"local" | "remote" | null>
    embeddingRepository?: Pick<EmbeddingRepository, "countStatusGlobal">
    messageEmbeddingRepository?: Pick<
      MessageEmbeddingRepository,
      "countStatusGlobal"
    >
  } = {},
) =>
  new ConfigureEmbeddingUseCase(settings, instanceRepository, {
    onTargetChanged: options.onTargetChanged,
    onTargetCleared: options.onTargetCleared,
    resolveLocality: options.resolveLocality,
    embeddingRepository: options.embeddingRepository,
    messageEmbeddingRepository: options.messageEmbeddingRepository,
  })

const lastSetManyEntries = (
  settings: SettingsRepository,
): Record<string, string> => {
  const calls = vi.mocked(settings.setMany).mock.calls
  return (calls[calls.length - 1]?.[0] ?? {}) as Record<string, string>
}

const dimensionWasCleared = (settings: SettingsRepository): boolean => {
  const clearedBySet = vi
    .mocked(settings.set)
    .mock.calls.some(
      ([key, value]) => key === "embeddings_dimension" && value === "",
    )
  const clearedBySetMany = vi
    .mocked(settings.setMany)
    .mock.calls.some(
      ([entries]) => entries.embeddings_dimension === "",
    )
  return clearedBySet || clearedBySetMany
}

const dimensionStayed = (settings: SettingsRepository): boolean =>
  !dimensionWasCleared(settings)

const reindexStateWritten = (
  settings: SettingsRepository,
): EmbeddingReindexStateDTO | undefined => {
  for (const [entries] of vi.mocked(settings.setMany).mock.calls) {
    const raw = entries[REINDEX_STATE_KEY]
    if (raw !== undefined) return JSON.parse(raw) as EmbeddingReindexStateDTO
  }
  return undefined
}

describe("ConfigureEmbeddingUseCase", () => {
  it("persists the provider, instance and both model slots under the RFC keys", async () => {
    const settings = buildSettings({
      embeddings_provider: "ollama",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_dimension: "768",
    })
    const useCase = buildUseCase(settings)

    await useCase.execute({
      provider: "ollama",
      providerInstanceId: null,
      models: {
        ollama: "mxbai-embed-large",
        openaiCompatible: "text-embedding-3-small",
      },
    })

    expect(settings.setMany).toHaveBeenCalledWith(
      expect.objectContaining({
        embeddings_provider: "ollama",
        embeddings_provider_instance_id: "",
        embeddings_model_ollama: "mxbai-embed-large",
        embeddings_model_openai_compatible: "text-embedding-3-small",
      }),
    )
    expect(dimensionWasCleared(settings)).toBe(true)
  })

  it("writes a pending reindex state and notifies the target change once", async () => {
    const settings = buildSettings({
      embeddings_provider: "ollama",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_dimension: "768",
    })
    const onTargetChanged = vi.fn()
    const useCase = buildUseCase(settings, undefined, { onTargetChanged })

    await useCase.execute({
      provider: "ollama",
      providerInstanceId: null,
      models: { ollama: "mxbai-embed-large" },
    })

    expect(settings.setMany).toHaveBeenCalledWith(
      expect.objectContaining({
        embeddings_dimension: "",
        [REINDEX_STATE_KEY]: JSON.stringify({
          status: "pending",
          target: {
            provider: "ollama",
            providerInstanceId: null,
            model: "mxbai-embed-large",
          },
          startedAt: null,
          finishedAt: null,
          indexed: 0,
          failed: 0,
          missing: null,
          errorCode: null,
        }),
      }),
    )
    expect(onTargetChanged).toHaveBeenCalledTimes(1)
    expect(onTargetChanged).toHaveBeenCalledWith({
      provider: "ollama",
      providerInstanceId: null,
      model: "mxbai-embed-large",
    })
  })

  it("writes a pending reindex state when only the provider instance changes", async () => {
    const settings = buildSettings({
      embeddings_provider: "openai-compatible",
      embeddings_provider_instance_id: "inst-1",
      embeddings_model_openai_compatible: "text-embedding-3-small",
      embeddings_dimension: "1536",
    })
    const onTargetChanged = vi.fn()
    const useCase = buildUseCase(settings, undefined, { onTargetChanged })

    await useCase.execute({
      provider: "openai-compatible",
      providerInstanceId: "inst-2",
      models: { openaiCompatible: "text-embedding-3-small" },
    })

    expect(reindexStateWritten(settings)).toEqual({
      status: "pending",
      target: {
        provider: "openai-compatible",
        providerInstanceId: "inst-2",
        model: "text-embedding-3-small",
      },
      startedAt: null,
      finishedAt: null,
      indexed: 0,
      failed: 0,
      missing: null,
      errorCode: null,
    })
    expect(onTargetChanged).toHaveBeenCalledTimes(1)
    expect(onTargetChanged).toHaveBeenCalledWith({
      provider: "openai-compatible",
      providerInstanceId: "inst-2",
      model: "text-embedding-3-small",
    })
  })

  it("disables embeddings by clearing the provider, instance and active dimension", async () => {
    const settings = buildSettings({
      embeddings_provider: "ollama",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_dimension: "768",
    })
    const instanceRepository = buildInstanceRepository()
    const onTargetChanged = vi.fn()
    const onTargetCleared = vi.fn()
    const useCase = buildUseCase(settings, instanceRepository, {
      onTargetChanged,
      onTargetCleared,
    })

    await useCase.execute({
      provider: null,
      providerInstanceId: "inst-1",
      models: {},
    })

    expect(instanceRepository.findById).not.toHaveBeenCalled()
    expect(settings.setMany).toHaveBeenCalledWith(
      expect.objectContaining({
        embeddings_provider: "",
        embeddings_provider_instance_id: "",
        embeddings_model_ollama: "",
        embeddings_model_openai_compatible: "",
      }),
    )
    expect(dimensionWasCleared(settings)).toBe(true)
    expect(reindexStateWritten(settings)).toEqual(IDLE_STATE)
    expect(onTargetChanged).not.toHaveBeenCalled()
    expect(onTargetCleared).toHaveBeenCalledTimes(1)
  })

  it("keeps the active dimension and stays idle when the configuration does not change", async () => {
    const settings = buildSettings({
      embeddings_provider: "ollama",
      embeddings_provider_instance_id: "",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_dimension: "768",
    })
    const onTargetChanged = vi.fn()
    const onTargetCleared = vi.fn()
    const useCase = buildUseCase(settings, undefined, {
      onTargetChanged,
      onTargetCleared,
    })

    await useCase.execute({
      provider: "ollama",
      providerInstanceId: null,
      models: { ollama: "nomic-embed-text" },
    })

    expect(dimensionStayed(settings)).toBe(true)
    const state = reindexStateWritten(settings)
    if (state) expect(state).toEqual(IDLE_STATE)
    expect(onTargetChanged).not.toHaveBeenCalled()
    expect(onTargetCleared).not.toHaveBeenCalled()
  })

  it("does not reindex when only an inactive model slot changes", async () => {
    const settings = buildSettings({
      embeddings_provider: "ollama",
      embeddings_provider_instance_id: "",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_model_openai_compatible: "text-embedding-3-small",
      embeddings_dimension: "768",
    })
    const onTargetChanged = vi.fn()
    const onTargetCleared = vi.fn()
    const useCase = buildUseCase(settings, undefined, {
      onTargetChanged,
      onTargetCleared,
    })

    await useCase.execute({
      provider: "ollama",
      providerInstanceId: null,
      models: {
        ollama: "nomic-embed-text",
        openaiCompatible: "text-embedding-3-large",
      },
    })

    const state = reindexStateWritten(settings)
    if (state) expect(state).toEqual(IDLE_STATE)
    expect(onTargetChanged).not.toHaveBeenCalled()
    expect(onTargetCleared).not.toHaveBeenCalled()
  })

  it("stays idle and does not schedule when the active model is empty", async () => {
    const settings = buildSettings({
      embeddings_provider: "ollama",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_dimension: "768",
    })
    const onTargetChanged = vi.fn()
    const onTargetCleared = vi.fn()
    const useCase = buildUseCase(settings, undefined, {
      onTargetChanged,
      onTargetCleared,
    })

    await useCase.execute({
      provider: "ollama",
      providerInstanceId: null,
      models: { ollama: "" },
    })

    expect(reindexStateWritten(settings)).toEqual(IDLE_STATE)
    expect(onTargetChanged).not.toHaveBeenCalled()
    expect(onTargetCleared).toHaveBeenCalledTimes(1)
  })

  it("accepts an instance whose kind matches the provider", async () => {
    const settings = buildSettings()
    const instanceRepository = buildInstanceRepository()
    const useCase = buildUseCase(settings, instanceRepository)

    await expect(
      useCase.execute({
        provider: "ollama",
        providerInstanceId: "inst-ollama",
        models: { ollama: "nomic-embed-text" },
      }),
    ).resolves.toBeUndefined()

    expect(instanceRepository.findById).toHaveBeenCalledWith("inst-ollama")
    expect(settings.setMany).toHaveBeenCalledWith(
      expect.objectContaining({
        embeddings_provider: "ollama",
        embeddings_provider_instance_id: "inst-ollama",
      }),
    )
  })

  it("rejects an instance whose kind does not match the provider", async () => {
    const settings = buildSettings()
    const usedInstance = buildInstance("inst-1", "openai-compatible")
    const instanceRepository = buildInstanceRepository({
      "inst-1": usedInstance,
    })
    const onTargetChanged = vi.fn()
    const useCase = buildUseCase(settings, instanceRepository, {
      onTargetChanged,
    })

    await expect(
      useCase.execute({
        provider: "ollama",
        providerInstanceId: "inst-1",
        models: { ollama: "nomic-embed-text" },
      }),
    ).rejects.toMatchObject({ code: "INVALID_EMBEDDING_INSTANCE" })

    expect(settings.setMany).not.toHaveBeenCalled()
    expect(onTargetChanged).not.toHaveBeenCalled()
  })

  it("never returns or forwards an API key", async () => {
    const settings = buildSettings({
      embeddings_provider: "openai-compatible",
      embeddings_provider_instance_id: "inst-1",
      provider_openai_compatible_api_key: "sk-secret-value",
      embeddings_dimension: "1536",
    })
    const onTargetChanged = vi.fn()
    const useCase = buildUseCase(settings, undefined, { onTargetChanged })

    const result = await useCase.execute({
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
    })

    expect(JSON.stringify(result ?? {})).not.toContain("sk-secret-value")
    expect(settings.setMany).toHaveBeenCalledWith(
      expect.objectContaining({
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_openai_compatible: "text-embedding-3-small",
      }),
    )
    expect(JSON.stringify(onTargetChanged.mock.calls)).not.toContain(
      "sk-secret-value",
    )
  })

  describe("embedding guardrails", () => {
    const storedTarget = {
      embeddings_provider: "ollama",
      embeddings_provider_instance_id: "",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_model_openai_compatible: "",
      embeddings_dimension: "768",
    }
    const unchangedTargetInput = {
      provider: "ollama" as const,
      providerInstanceId: null,
      models: { ollama: "nomic-embed-text" },
    }

    const buildConfirmationEmbeddingRepository = (missing: number) => {
      const countStatusGlobal = vi.fn(async () => ({ indexed: 3, missing }))
      return {
        repository: { countStatusGlobal } as unknown as Pick<
          EmbeddingRepository,
          "countStatusGlobal"
        >,
        countStatusGlobal,
      }
    }

    it("persists only the guardrail keys when the target is unchanged", async () => {
      const storedState = JSON.stringify({
        ...IDLE_STATE,
        status: "completed",
        target: {
          provider: "ollama",
          providerInstanceId: null,
          model: "nomic-embed-text",
        },
        startedAt: now,
        finishedAt: now,
        indexed: 3,
      })
      const settings = buildSettings({
        ...storedTarget,
        [REINDEX_STATE_KEY]: storedState,
      })
      const onTargetChanged = vi.fn()
      const onTargetCleared = vi.fn()
      const { repository, countStatusGlobal } =
        buildConfirmationEmbeddingRepository(9)
      const resolveLocality = vi.fn(async () => "remote" as const)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        onTargetCleared,
        resolveLocality,
        embeddingRepository: repository,
      })

      await useCase.execute({
        ...unchangedTargetInput,
        retry: { enabled: false, maxAttempts: 4 },
        remoteReindexLimit: 500,
      })

      expect(lastSetManyEntries(settings)).toEqual({
        embeddings_retry_enabled: "false",
        embeddings_retry_max_attempts: "4",
        embeddings_reindex_remote_limit: "500",
      })
      expect(await settings.get("embeddings_dimension")).toBe("768")
      expect(await settings.get(REINDEX_STATE_KEY)).toBe(storedState)
      expect(onTargetChanged).not.toHaveBeenCalled()
      expect(onTargetCleared).not.toHaveBeenCalled()
      expect(countStatusGlobal).not.toHaveBeenCalled()
    })

    it("writes only the provided guardrail fields and preserves the rest", async () => {
      const settings = buildSettings({
        ...storedTarget,
        embeddings_retry_enabled: "false",
        embeddings_retry_max_attempts: "4",
        embeddings_reindex_remote_limit: "300",
      })
      const useCase = buildUseCase(settings)

      await useCase.execute({
        ...unchangedTargetInput,
        retry: { enabled: true },
      })
      expect(lastSetManyEntries(settings)).toEqual({
        embeddings_retry_enabled: "true",
      })

      await useCase.execute({
        ...unchangedTargetInput,
        retry: { maxAttempts: 2 },
      })
      expect(lastSetManyEntries(settings)).toEqual({
        embeddings_retry_max_attempts: "2",
      })

      await useCase.execute({
        ...unchangedTargetInput,
        remoteReindexLimit: 750,
      })
      expect(lastSetManyEntries(settings)).toEqual({
        embeddings_reindex_remote_limit: "750",
      })

      expect(await settings.get("embeddings_retry_enabled")).toBe("true")
      expect(await settings.get("embeddings_retry_max_attempts")).toBe("2")
      expect(await settings.get("embeddings_reindex_remote_limit")).toBe("750")
    })

    it.each([
      [0, "1"],
      [99, "5"],
      [3, "3"],
    ])("clamps maxAttempts %s to %s in the use case", async (attempts, stored) => {
      const settings = buildSettings(storedTarget)
      const useCase = buildUseCase(settings)

      await useCase.execute({
        ...unchangedTargetInput,
        retry: { maxAttempts: attempts },
      })

      expect(lastSetManyEntries(settings)).toEqual({
        embeddings_retry_max_attempts: stored,
      })
    })

    it.each([
      [0, "1"],
      [999999, "10000"],
      [250, "250"],
    ])(
      "clamps remoteReindexLimit %s to %s in the use case",
      async (limit, stored) => {
        const settings = buildSettings(storedTarget)
        const useCase = buildUseCase(settings)

        await useCase.execute({
          ...unchangedTargetInput,
          remoteReindexLimit: limit,
        })

        expect(lastSetManyEntries(settings)).toEqual({
          embeddings_reindex_remote_limit: stored,
        })
      },
    )
  })

  describe("remote reindex confirmation", () => {
    const remoteInput = {
      provider: "openai-compatible" as const,
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
    }
    const storedOllama = {
      embeddings_provider: "ollama",
      embeddings_provider_instance_id: "",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_dimension: "768",
    }

    const buildConfirmationEmbeddingRepository = (missing: number) => {
      const countStatusGlobal = vi.fn(async () => ({ indexed: 2, missing }))
      return {
        repository: { countStatusGlobal } as unknown as Pick<
          EmbeddingRepository,
          "countStatusGlobal"
        >,
        countStatusGlobal,
      }
    }

    it("rejects a remote target change without confirmRemoteReindex with the pending memory count", async () => {
      const settings = buildSettings(storedOllama)
      const onTargetChanged = vi.fn()
      const { repository, countStatusGlobal } =
        buildConfirmationEmbeddingRepository(7)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: repository,
      })

      await expect(useCase.execute(remoteInput)).rejects.toMatchObject({
        code: "REMOTE_REINDEX_CONFIRMATION_REQUIRED",
        statusCode: 409,
        details: { pendingMemories: 7 },
      })

      expect(countStatusGlobal).toHaveBeenCalledTimes(1)
      expect(countStatusGlobal).toHaveBeenCalledWith({
        provider: "openai-compatible",
        model: "text-embedding-3-small",
        dimension: null,
      })
      expect(settings.setMany).not.toHaveBeenCalled()
      expect(onTargetChanged).not.toHaveBeenCalled()
    })

    it("accepts a confirmed remote target change and queues a pending reindex without counting", async () => {
      const settings = buildSettings(storedOllama)
      const onTargetChanged = vi.fn()
      const { repository, countStatusGlobal } =
        buildConfirmationEmbeddingRepository(7)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: repository,
      })

      await expect(
        useCase.execute({ ...remoteInput, confirmRemoteReindex: true }),
      ).resolves.toBeUndefined()

      expect(countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetChanged).toHaveBeenCalledTimes(1)
      expect(onTargetChanged).toHaveBeenCalledWith({
        provider: "openai-compatible",
        providerInstanceId: "inst-1",
        model: "text-embedding-3-small",
      })
      expect(reindexStateWritten(settings)).toEqual({
        status: "pending",
        target: {
          provider: "openai-compatible",
          providerInstanceId: "inst-1",
          model: "text-embedding-3-small",
        },
        startedAt: null,
        finishedAt: null,
        indexed: 0,
        failed: 0,
        missing: null,
        errorCode: null,
      })
    })

    it("does not ask for confirmation when the target changes to a local one", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_model_ollama: "nomic-embed-text",
      })
      const onTargetChanged = vi.fn()
      const { repository, countStatusGlobal } =
        buildConfirmationEmbeddingRepository(7)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "local" as const),
        embeddingRepository: repository,
      })

      await expect(
        useCase.execute({
          provider: "ollama",
          providerInstanceId: null,
          models: { ollama: "mxbai-embed-large" },
        }),
      ).resolves.toBeUndefined()

      expect(countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetChanged).toHaveBeenCalledWith({
        provider: "ollama",
        providerInstanceId: null,
        model: "mxbai-embed-large",
      })
    })

    it("does not ask for confirmation or count when the target does not change", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_openai_compatible: "text-embedding-3-small",
      })
      const onTargetChanged = vi.fn()
      const onTargetCleared = vi.fn()
      const { repository, countStatusGlobal } =
        buildConfirmationEmbeddingRepository(7)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        onTargetCleared,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: repository,
      })

      await expect(useCase.execute(remoteInput)).resolves.toBeUndefined()

      expect(countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetChanged).not.toHaveBeenCalled()
      expect(onTargetCleared).not.toHaveBeenCalled()
      expect(dimensionStayed(settings)).toBe(true)
    })

    it("disables embeddings without asking for confirmation or counting", async () => {
      const settings = buildSettings(storedOllama)
      const onTargetCleared = vi.fn()
      const { repository, countStatusGlobal } =
        buildConfirmationEmbeddingRepository(7)
      const useCase = buildUseCase(settings, undefined, {
        onTargetCleared,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: repository,
      })

      await expect(
        useCase.execute({
          provider: null,
          providerInstanceId: null,
          models: {},
        }),
      ).resolves.toBeUndefined()

      expect(countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetCleared).toHaveBeenCalledTimes(1)
    })
  })

  describe("S148 message RAG configuration", () => {
    const storedOllama = {
      embeddings_provider: "ollama",
      embeddings_provider_instance_id: "",
      embeddings_model_ollama: "nomic-embed-text",
      embeddings_model_openai_compatible: "",
      embeddings_dimension: "768",
    }
    const unchangedOllama = {
      provider: "ollama" as const,
      providerInstanceId: null,
      models: { ollama: "nomic-embed-text" },
    }
    const remoteInput = {
      provider: "openai-compatible" as const,
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
    }
    const messageRagStateWritten = (
      settings: SettingsRepository,
    ): Record<string, unknown> | undefined => {
      const calls = vi.mocked(settings.setMany).mock.calls
      for (let index = calls.length - 1; index >= 0; index -= 1) {
        const raw = calls[index]?.[0]?.message_rag_reindex_state
        if (raw !== undefined) return JSON.parse(raw) as Record<string, unknown>
      }
      return undefined
    }
    const buildConfirmationEmbeddingRepository = (missing: number) => {
      const countStatusGlobal = vi.fn(async () => ({ indexed: 2, missing }))
      return {
        repository: { countStatusGlobal } as unknown as Pick<
          EmbeddingRepository,
          "countStatusGlobal"
        >,
        countStatusGlobal,
      }
    }
    const buildMessageRepo = (pendingMessages: number) => {
      const countStatusGlobal = vi.fn(async () => ({
        indexedMessages: 0,
        missingMessages: pendingMessages,
      }))
      return {
        repository: { countStatusGlobal } as unknown as Pick<
          MessageEmbeddingRepository,
          "countStatusGlobal"
        >,
        countStatusGlobal,
      }
    }

    it("CFG1: persists only messageRag keys and never reindexes when the target is unchanged", async () => {
      const settings = buildSettings(storedOllama)
      const onTargetChanged = vi.fn()
      const onTargetCleared = vi.fn()
      const memoryRepo = buildConfirmationEmbeddingRepository(3)
      const messageRepo = buildMessageRepo(5)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        onTargetCleared,
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await useCase.execute({
        ...unchangedOllama,
        messageRag: { enabled: true, remoteMessageLimit: 42 },
      })

      expect(lastSetManyEntries(settings)).toEqual({
        embeddings_message_rag_enabled: "true",
        embeddings_message_rag_remote_limit: "42",
      })
      expect(onTargetChanged).not.toHaveBeenCalled()
      expect(onTargetCleared).not.toHaveBeenCalled()
      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(await settings.get("embeddings_dimension")).toBe("768")
    })

    it.each([
      [0, "1"],
      [999999, "10000"],
      [250, "250"],
    ])(
      "CFG1: clamps messageRag remoteMessageLimit %s to %s",
      async (limit, stored) => {
        const settings = buildSettings(storedOllama)
        const useCase = buildUseCase(settings)

        await useCase.execute({
          ...unchangedOllama,
          messageRag: { remoteMessageLimit: limit },
        })

        expect(lastSetManyEntries(settings)).toEqual({
          embeddings_message_rag_remote_limit: stored,
        })
      },
    )

    it("CFG3: leaves a target change to a local one without 409 and queues both pending states", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_message_rag_enabled: "true",
      })
      const onTargetChanged = vi.fn()
      const memoryRepo = buildConfirmationEmbeddingRepository(1)
      const messageRepo = buildMessageRepo(4)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "local" as const),
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await useCase.execute({
        provider: "ollama",
        providerInstanceId: null,
        models: { ollama: "mxbai-embed-large" },
      })

      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetChanged).toHaveBeenCalledTimes(1)
      expect(reindexStateWritten(settings)).toMatchObject({
        status: "pending",
        target: {
          provider: "ollama",
          providerInstanceId: null,
          model: "mxbai-embed-large",
        },
      })
      expect(messageRagStateWritten(settings)).toMatchObject({
        status: "pending",
        target: {
          provider: "ollama",
          providerInstanceId: null,
          model: "mxbai-embed-large",
        },
      })
      const last = lastSetManyEntries(settings)
      expect(last).toHaveProperty("embeddings_reindex_state")
      expect(last).toHaveProperty("message_rag_reindex_state")
    })

    it("CFG3: target unchanged on a remote target does not ask for confirmation or reindex", async () => {
      const settings = buildSettings({
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_openai_compatible: "text-embedding-3-small",
        embeddings_dimension: "1536",
        embeddings_message_rag_enabled: "true",
      })
      const memoryRepo = buildConfirmationEmbeddingRepository(1)
      const messageRepo = buildMessageRepo(1)
      const onTargetChanged = vi.fn()
      const onTargetCleared = vi.fn()
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        onTargetCleared,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(useCase.execute(remoteInput)).resolves.toBeUndefined()

      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetChanged).not.toHaveBeenCalled()
      expect(onTargetCleared).not.toHaveBeenCalled()
    })

    it.each([
      ["RAG off", "false"],
      ["RAG on", "true"],
    ])(
      "CFG3: remote target change with %s rejects memory first and never counts messages",
      async (_label, flag) => {
        const settings = buildSettings({
          ...storedOllama,
          embeddings_message_rag_enabled: flag,
        })
        const memoryRepo = buildConfirmationEmbeddingRepository(7)
        const messageRepo = buildMessageRepo(9)
        const onTargetChanged = vi.fn()
        const useCase = buildUseCase(settings, undefined, {
          onTargetChanged,
          resolveLocality: vi.fn(async () => "remote" as const),
          embeddingRepository: memoryRepo.repository,
          messageEmbeddingRepository: messageRepo.repository,
        })

        await expect(useCase.execute(remoteInput)).rejects.toMatchObject({
          code: "REMOTE_REINDEX_CONFIRMATION_REQUIRED",
          statusCode: 409,
          details: { pendingMemories: 7 },
        })
        expect(memoryRepo.countStatusGlobal).toHaveBeenCalledTimes(1)
        expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
        expect(settings.setMany).not.toHaveBeenCalled()
        expect(onTargetChanged).not.toHaveBeenCalled()
      },
    )

    it("CFG3: confirmed memory change with RAG on rejects with message-RAG confirmation and pendingMessages", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_message_rag_enabled: "true",
      })
      const memoryRepo = buildConfirmationEmbeddingRepository(7)
      const messageRepo = buildMessageRepo(9)
      const onTargetChanged = vi.fn()
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(
        useCase.execute({ ...remoteInput, confirmRemoteReindex: true }),
      ).rejects.toMatchObject({
        code: "REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED",
        statusCode: 409,
        details: { pendingMessages: 9 },
      })
      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).toHaveBeenCalledTimes(1)
      expect(messageRepo.countStatusGlobal).toHaveBeenCalledWith({
        provider: "openai-compatible",
        model: "text-embedding-3-small",
        dimension: null,
      })
      expect(settings.setMany).not.toHaveBeenCalled()
      expect(onTargetChanged).not.toHaveBeenCalled()
    })

    it("CFG3: accepts both confirmations and queues both pending states in the same setMany", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_message_rag_enabled: "true",
      })
      const memoryRepo = buildConfirmationEmbeddingRepository(7)
      const messageRepo = buildMessageRepo(9)
      const onTargetChanged = vi.fn()
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(
        useCase.execute({
          ...remoteInput,
          confirmRemoteReindex: true,
          messageRag: { confirmRemoteMessageRag: true },
        }),
      ).resolves.toBeUndefined()

      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetChanged).toHaveBeenCalledTimes(1)
      const entries = lastSetManyEntries(settings)
      expect(entries).toHaveProperty("embeddings_reindex_state")
      expect(entries).toHaveProperty("message_rag_reindex_state")
      expect(reindexStateWritten(settings)).toMatchObject({ status: "pending" })
      expect(messageRagStateWritten(settings)).toMatchObject({
        status: "pending",
      })
    })

    it("CFG3: confirmed memory change with RAG off queues both pending states", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_message_rag_enabled: "false",
      })
      const memoryRepo = buildConfirmationEmbeddingRepository(7)
      const messageRepo = buildMessageRepo(9)
      const useCase = buildUseCase(settings, undefined, {
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(
        useCase.execute({ ...remoteInput, confirmRemoteReindex: true }),
      ).resolves.toBeUndefined()

      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      const entries = lastSetManyEntries(settings)
      expect(entries).toHaveProperty("embeddings_reindex_state")
      expect(entries).toHaveProperty("message_rag_reindex_state")
      expect(messageRagStateWritten(settings)).toMatchObject({
        status: "pending",
      })
    })

    it("CFG3: enabling RAG on a pending remote target requires message-RAG confirmation", async () => {
      const settings = buildSettings({
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_openai_compatible: "text-embedding-3-small",
        embeddings_dimension: "1536",
        embeddings_message_rag_enabled: "false",
      })
      const memoryRepo = buildConfirmationEmbeddingRepository(7)
      const messageRepo = buildMessageRepo(5)
      const onTargetChanged = vi.fn()
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(
        useCase.execute({
          provider: "openai-compatible",
          providerInstanceId: "inst-1",
          models: { openaiCompatible: "text-embedding-3-small" },
          messageRag: { enabled: true },
        }),
      ).rejects.toMatchObject({
        code: "REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED",
        statusCode: 409,
        details: { pendingMessages: 5 },
      })
      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).toHaveBeenCalledWith({
        provider: "openai-compatible",
        model: "text-embedding-3-small",
        dimension: null,
      })
      expect(settings.setMany).not.toHaveBeenCalled()
      expect(onTargetChanged).not.toHaveBeenCalled()
    })

    it("CFG3: enabling RAG without an active target stores the flag without backfill or 409", async () => {
      const settings = buildSettings()
      const memoryRepo = buildConfirmationEmbeddingRepository(3)
      const messageRepo = buildMessageRepo(5)
      const onTargetChanged = vi.fn()
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        resolveLocality: vi.fn(async () => "remote" as const),
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(
        useCase.execute({
          provider: null,
          providerInstanceId: null,
          models: {},
          messageRag: { enabled: true },
        }),
      ).resolves.toBeUndefined()

      expect(await settings.get(MESSAGE_RAG_FLAG_KEY)).toBe("true")
      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(onTargetChanged).not.toHaveBeenCalled()
    })

    it("CFG3: clearing the target writes both idle states and cancels", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_message_rag_enabled: "true",
      })
      const memoryRepo = buildConfirmationEmbeddingRepository(3)
      const messageRepo = buildMessageRepo(5)
      const onTargetCleared = vi.fn()
      const useCase = buildUseCase(settings, undefined, {
        onTargetCleared,
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(
        useCase.execute({
          provider: null,
          providerInstanceId: null,
          models: {},
        }),
      ).resolves.toBeUndefined()

      expect(onTargetCleared).toHaveBeenCalledTimes(1)
      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(reindexStateWritten(settings)?.status).toBe("idle")
      expect(messageRagStateWritten(settings)?.status).toBe("idle")
    })

    it("CFG3: disabling RAG persists the flag and leaves the message reindex idle", async () => {
      const settings = buildSettings({
        ...storedOllama,
        embeddings_message_rag_enabled: "true",
        [MESSAGE_RAG_STATE_KEY]: JSON.stringify({
          status: "pending",
          target: {
            provider: "ollama",
            providerInstanceId: null,
            model: "nomic-embed-text",
          },
          startedAt: null,
          finishedAt: null,
          indexed: 0,
          failed: 0,
          missing: null,
          errorCode: null,
        }),
      })
      const onTargetChanged = vi.fn()
      const memoryRepo = buildConfirmationEmbeddingRepository(3)
      const messageRepo = buildMessageRepo(5)
      const useCase = buildUseCase(settings, undefined, {
        onTargetChanged,
        embeddingRepository: memoryRepo.repository,
        messageEmbeddingRepository: messageRepo.repository,
      })

      await expect(
        useCase.execute({
          ...unchangedOllama,
          messageRag: { enabled: false },
        }),
      ).resolves.toBeUndefined()

      expect(await settings.get(MESSAGE_RAG_FLAG_KEY)).toBe("false")
      expect(messageRagStateWritten(settings)).toMatchObject({ status: "idle" })
      expect(onTargetChanged).not.toHaveBeenCalled()
      expect(memoryRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(messageRepo.countStatusGlobal).not.toHaveBeenCalled()
      expect(await settings.get("embeddings_dimension")).toBe("768")
    })
  })
})
