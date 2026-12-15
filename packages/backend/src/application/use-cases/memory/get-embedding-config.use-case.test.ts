import { describe, expect, it, vi } from "vitest"

import type {
  EmbeddingConfigDTO,
  EmbeddingReindexStateDTO,
} from "@workspace/shared/types/embedding"

import type { EmbeddingRepository } from "../../../domain/ports/embedding.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import { GetEmbeddingConfigUseCase } from "./get-embedding-config.use-case"

const REINDEX_STATE_KEY = "embeddings_reindex_state"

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

const COMPLETED_STATE: EmbeddingReindexStateDTO = {
  status: "completed",
  target: {
    provider: "openai-compatible",
    providerInstanceId: "inst-1",
    model: "text-embedding-3-small",
  },
  startedAt: "2026-12-06T10:00:00.000Z",
  finishedAt: "2026-12-06T10:00:04.000Z",
  indexed: 7,
  failed: 1,
  missing: 2,
  errorCode: null,
}

const buildSettings = (
  stored: Record<string, string | null> = {},
): SettingsRepository => ({
  get: vi.fn(async (key) => stored[key] ?? null),
  getMany: vi.fn(async () => stored),
  set: vi.fn(async () => {}),
  setMany: vi.fn(async () => {}),
})

const buildInstanceRepository = (
  apiKey: string | null = null,
): ProviderInstanceRepository => ({
  list: vi.fn(async () => []),
  findById: vi.fn(async (id) =>
    id === "inst-1"
      ? {
          id: "inst-1",
          kind: "openai-compatible" as const,
          name: "Remote",
          url: "https://api.example.com/v1",
          hasApiKey: apiKey !== null,
          apiKey,
          createdAt: "2026-11-21T12:00:00.000Z",
          updatedAt: "2026-11-21T12:00:00.000Z",
        }
      : null,
  ),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(async () => {}),
})

const buildEmbeddingRepository = (params: {
  indexed?: number
  missing?: number
} = {}) => {
  const countStatusGlobal = vi.fn(async () => ({
    indexed: params.indexed ?? 0,
    missing: params.missing ?? 0,
  }))
  const countStatus = vi.fn(async () => ({ indexed: 0, missing: 0 }))
  const repository = {
    upsert: vi.fn(async () => {}),
    findByMemoryIds: vi.fn(async () => []),
    deleteByMemoryId: vi.fn(async () => {}),
    deleteByMemoryIds: vi.fn(async () => {}),
    listMissingForConversation: vi.fn(async () => []),
    countStatus,
    // The method does not exist on the port yet, so the test keeps the runtime
    // assertion while the slice is red.
    countStatusGlobal,
  } as unknown as EmbeddingRepository
  return { repository, countStatusGlobal, countStatus }
}

const buildUseCase = (params: {
  settings?: Record<string, string | null>
  indexed?: number
  missing?: number
  apiKey?: string | null
} = {}) => {
  const { repository, countStatusGlobal, countStatus } =
    buildEmbeddingRepository(params)
  const instanceRepository = buildInstanceRepository(params.apiKey ?? null)
  const settings = buildSettings(params.settings)
  const useCase = new GetEmbeddingConfigUseCase(
    settings,
    instanceRepository,
    repository,
  )
  return {
    useCase,
    settings,
    countStatusGlobal,
    countStatus,
    instanceRepository,
  }
}

describe("GetEmbeddingConfigUseCase", () => {
  it("returns the config, the global index status and the parsed reindex state", async () => {
    const { useCase, countStatusGlobal, countStatus } = buildUseCase({
      settings: {
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_ollama: "nomic-embed-text",
        embeddings_model_openai_compatible: "text-embedding-3-small",
        embeddings_dimension: "8",
        [REINDEX_STATE_KEY]: JSON.stringify(COMPLETED_STATE),
      },
      indexed: 2,
      missing: 1,
      apiKey: "sk-secret-value",
    })

    const result: EmbeddingConfigDTO = await useCase.execute()

    expect(result).toEqual({
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: {
        ollama: "nomic-embed-text",
        openaiCompatible: "text-embedding-3-small",
      },
      hasApiKey: true,
      enabled: true,
      dimension: 8,
      status: { indexed: 2, missing: 1 },
      reindex: COMPLETED_STATE,
    })
    expect(countStatusGlobal).toHaveBeenCalledTimes(1)
    expect(countStatusGlobal).toHaveBeenCalledWith({
      provider: "openai-compatible",
      model: "text-embedding-3-small",
      dimension: 8,
    })
    expect(countStatus).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain("sk-secret-value")
  })

  it("counts every memory missing through the global aggregation before the first embed", async () => {
    const { useCase, countStatusGlobal, countStatus } = buildUseCase({
      settings: {
        embeddings_provider: "ollama",
        embeddings_model_ollama: "nomic-embed-text",
      },
      indexed: 0,
      missing: 3,
    })

    const result = await useCase.execute()

    expect(result.dimension).toBeNull()
    expect(result.status).toEqual({ indexed: 0, missing: 3 })
    expect(countStatusGlobal).toHaveBeenCalledTimes(1)
    expect(countStatusGlobal).toHaveBeenCalledWith({
      provider: "ollama",
      model: "nomic-embed-text",
      dimension: null,
    })
    expect(countStatus).not.toHaveBeenCalled()
  })

  it("reports disabled and zero status when nothing is configured", async () => {
    const { useCase, countStatusGlobal } = buildUseCase()

    const result = await useCase.execute()

    expect(result).toEqual({
      provider: null,
      providerInstanceId: null,
      models: {},
      hasApiKey: false,
      enabled: false,
      dimension: null,
      status: { indexed: 0, missing: 0 },
      reindex: IDLE_STATE,
    })
    expect(countStatusGlobal).not.toHaveBeenCalled()
  })

  it("returns an idle reindex state without mutating settings when the persisted JSON is corrupt", async () => {
    const { useCase, settings } = buildUseCase({
      settings: {
        embeddings_provider: "ollama",
        embeddings_model_ollama: "nomic-embed-text",
        [REINDEX_STATE_KEY]: '{"status":"running"',
      },
    })

    const result = await useCase.execute()

    expect(result.reindex).toEqual(IDLE_STATE)
    expect(settings.set).not.toHaveBeenCalled()
    expect(settings.setMany).not.toHaveBeenCalled()
  })

  it("treats an empty stored dimension as null", async () => {
    const { useCase } = buildUseCase({
      settings: {
        embeddings_provider: "ollama",
        embeddings_model_ollama: "nomic-embed-text",
        embeddings_dimension: "",
      },
    })

    const result = await useCase.execute()

    expect(result.dimension).toBeNull()
  })

  it("does not require an API key for local Ollama", async () => {
    const { useCase } = buildUseCase({
      settings: {
        embeddings_provider: "ollama",
        embeddings_model_ollama: "nomic-embed-text",
      },
    })

    const result = await useCase.execute()

    expect(result).toMatchObject({
      provider: "ollama",
      providerInstanceId: null,
      hasApiKey: false,
      enabled: true,
      reindex: IDLE_STATE,
    })
  })

  it("reports the global OpenAI-compatible API key without an instance", async () => {
    const secret = "sk-global-secret"
    const { useCase, instanceRepository } = buildUseCase({
      settings: {
        embeddings_provider: "openai-compatible",
        embeddings_model_openai_compatible: "text-embedding-3-small",
        provider_openai_compatible_api_key: secret,
      },
    })

    const result = await useCase.execute()

    expect(result.hasApiKey).toBe(true)
    expect(result.providerInstanceId).toBeNull()
    expect(instanceRepository.findById).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it("falls back to a null provider when the stored provider is unknown", async () => {
    const { useCase } = buildUseCase({
      settings: { embeddings_provider: "not-a-provider" },
    })

    const result = await useCase.execute()

    expect(result.provider).toBeNull()
    expect(result.enabled).toBe(false)
    expect(result.reindex).toEqual(IDLE_STATE)
  })

  it("never exposes memory text, vectors or API keys through the reindex DTO", async () => {
    const sentinel = "S142_SECRET_MEMORY_TEXT"
    const { useCase } = buildUseCase({
      settings: {
        embeddings_provider: "ollama",
        embeddings_model_ollama: "nomic-embed-text",
        [REINDEX_STATE_KEY]: JSON.stringify(COMPLETED_STATE),
        memory_text: sentinel,
        memory_vector: sentinel,
        provider_api_key: sentinel,
      },
    })

    const result = await useCase.execute()

    expect(JSON.stringify(result)).not.toContain(sentinel)
  })
})
