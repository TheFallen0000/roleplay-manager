import { describe, expect, it, vi } from "vitest"

import type {
  EmbeddingConfigDTO,
  EmbeddingReindexStateDTO,
  MessageRagReindexStateDTO,
} from "@workspace/shared/types/embedding"

import type { EmbeddingRepository } from "../../../domain/ports/embedding.repository"
import type { MessageEmbeddingRepository } from "../../../domain/ports/message-embedding.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import {
  parseEmbeddingRemoteReindexLimit,
  resolveEmbeddingConfig,
} from "../../services/embedding/embedding-config"
import { GetEmbeddingConfigUseCase } from "./get-embedding-config.use-case"

const REINDEX_STATE_KEY = "embeddings_reindex_state"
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
  limitReached: false,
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
  limitReached: false,
}

const IDLE_MESSAGE_RAG_STATE: MessageRagReindexStateDTO = {
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
  limitReached: false,
}

const COMPLETED_MESSAGE_RAG_STATE: MessageRagReindexStateDTO = {
  status: "completed",
  target: {
    provider: "openai-compatible",
    providerInstanceId: "inst-1",
    model: "text-embedding-3-small",
  },
  startedAt: "2026-12-20T10:00:00.000Z",
  finishedAt: "2026-12-20T10:00:04.000Z",
  indexed: 12,
  failed: 1,
  missing: 3,
  errorCode: null,
  limitReached: false,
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
  messageIndexed?: number
  messageMissing?: number
  apiKey?: string | null
  locality?: "local" | "remote" | null
} = {}) => {
  const { repository, countStatusGlobal, countStatus } =
    buildEmbeddingRepository(params)
  const messageCountStatusGlobal = vi.fn(async () => ({
    indexedMessages: params.messageIndexed ?? 0,
    missingMessages: params.messageMissing ?? 0,
  }))
  const messageEmbeddingRepository = {
    countStatusGlobal: messageCountStatusGlobal,
  } as unknown as Pick<MessageEmbeddingRepository, "countStatusGlobal">
  const instanceRepository = buildInstanceRepository(params.apiKey ?? null)
  const settings = buildSettings(params.settings)
  const resolveLocality = vi.fn(
    async (): Promise<"local" | "remote" | null> =>
      params.locality === undefined ? "local" : params.locality,
  )
  const useCase = new GetEmbeddingConfigUseCase(
    settings,
    instanceRepository,
    repository,
    resolveLocality,
    messageEmbeddingRepository,
  )
  return {
    useCase,
    settings,
    countStatusGlobal,
    countStatus,
    messageCountStatusGlobal,
    messageEmbeddingRepository,
    instanceRepository,
    resolveLocality,
  }
}

describe("GetEmbeddingConfigUseCase", () => {
  it("returns the config, the global index status and the parsed reindex state", async () => {
    const {
      useCase,
      countStatusGlobal,
      countStatus,
      messageCountStatusGlobal,
    } = buildUseCase({
      settings: {
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_ollama: "nomic-embed-text",
        embeddings_model_openai_compatible: "text-embedding-3-small",
        embeddings_dimension: "8",
        [REINDEX_STATE_KEY]: JSON.stringify(COMPLETED_STATE),
        embeddings_message_rag_enabled: "true",
        embeddings_message_rag_remote_limit: "350",
        [MESSAGE_RAG_STATE_KEY]: JSON.stringify(COMPLETED_MESSAGE_RAG_STATE),
      },
      indexed: 2,
      missing: 1,
      messageIndexed: 4,
      messageMissing: 6,
      apiKey: "sk-secret-value",
      locality: "remote",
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
      targetLocality: "remote",
      retry: { enabled: true, maxAttempts: 3 },
      remoteReindexLimit: 200,
      reindex: COMPLETED_STATE,
      messageRag: {
        enabled: true,
        remoteMessageLimit: 350,
        reindex: COMPLETED_MESSAGE_RAG_STATE,
        status: { indexedMessages: 4, missingMessages: 6 },
      },
    })
    expect(countStatusGlobal).toHaveBeenCalledTimes(1)
    expect(countStatusGlobal).toHaveBeenCalledWith({
      provider: "openai-compatible",
      model: "text-embedding-3-small",
      dimension: 8,
    })
    expect(messageCountStatusGlobal).toHaveBeenCalledTimes(1)
    expect(messageCountStatusGlobal).toHaveBeenCalledWith({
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
    const { useCase, countStatusGlobal, messageCountStatusGlobal } =
      buildUseCase()

    const result = await useCase.execute()

    expect(result).toEqual({
      provider: null,
      providerInstanceId: null,
      models: {},
      hasApiKey: false,
      enabled: false,
      dimension: null,
      status: { indexed: 0, missing: 0 },
      targetLocality: null,
      retry: { enabled: true, maxAttempts: 3 },
      remoteReindexLimit: 200,
      reindex: IDLE_STATE,
      messageRag: {
        enabled: false,
        remoteMessageLimit: 200,
        reindex: IDLE_MESSAGE_RAG_STATE,
        status: { indexedMessages: 0, missingMessages: 0 },
      },
    })
    expect(countStatusGlobal).not.toHaveBeenCalled()
    expect(messageCountStatusGlobal).not.toHaveBeenCalled()
  })

  it("returns persisted guardrail values and the resolved target locality", async () => {
    const { useCase, resolveLocality } = buildUseCase({
      settings: {
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_openai_compatible: "text-embedding-3-small",
        embeddings_dimension: "8",
        embeddings_retry_enabled: "false",
        embeddings_retry_max_attempts: "4",
        embeddings_reindex_remote_limit: "350",
      },
      locality: "remote",
    })

    const result = await useCase.execute()

    expect(result).toMatchObject({
      targetLocality: "remote",
      retry: { enabled: false, maxAttempts: 4 },
      remoteReindexLimit: 350,
    })
    expect(resolveLocality).toHaveBeenCalled()
  })

  it("returns null locality and persisted guardrails when embeddings are disabled", async () => {
    const { useCase } = buildUseCase({
      settings: {
        embeddings_retry_enabled: "false",
        embeddings_retry_max_attempts: "4",
        embeddings_reindex_remote_limit: "350",
      },
      locality: "remote",
    })

    const result = await useCase.execute()

    expect(result).toMatchObject({
      provider: null,
      targetLocality: null,
      retry: { enabled: false, maxAttempts: 4 },
      remoteReindexLimit: 350,
    })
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

  it("CFG2: reports message RAG disabled by default even with embeddings enabled and does not count messages", async () => {
    const { useCase, messageCountStatusGlobal } = buildUseCase({
      settings: {
        embeddings_provider: "ollama",
        embeddings_model_ollama: "nomic-embed-text",
      },
    })

    const result = await useCase.execute()

    expect(result.messageRag).toEqual({
      enabled: false,
      remoteMessageLimit: 200,
      reindex: IDLE_MESSAGE_RAG_STATE,
      status: { indexedMessages: 0, missingMessages: 0 },
    })
    expect(messageCountStatusGlobal).not.toHaveBeenCalled()
  })

  it("CFG2: keeps message RAG effectively disabled when embeddings are off and clamps the stored limit", async () => {
    const { useCase, messageCountStatusGlobal } = buildUseCase({
      settings: {
        embeddings_message_rag_enabled: "true",
        embeddings_message_rag_remote_limit: "999999",
      },
    })

    const result = await useCase.execute()

    expect(result.messageRag).toEqual({
      enabled: false,
      remoteMessageLimit: 10000,
      reindex: IDLE_MESSAGE_RAG_STATE,
      status: { indexedMessages: 0, missingMessages: 0 },
    })
    expect(messageCountStatusGlobal).not.toHaveBeenCalled()
  })

  it("CFG2: tolerates a corrupt message RAG reindex state without writing settings", async () => {
    const { useCase, settings } = buildUseCase({
      settings: {
        embeddings_provider: "ollama",
        embeddings_model_ollama: "nomic-embed-text",
        embeddings_message_rag_enabled: "true",
        [MESSAGE_RAG_STATE_KEY]: '{"status":"running"',
      },
    })

    const result = await useCase.execute()

    expect(result.messageRag?.reindex).toEqual(IDLE_MESSAGE_RAG_STATE)
    expect(settings.set).not.toHaveBeenCalled()
    expect(settings.setMany).not.toHaveBeenCalled()
  })

  it("PRV1: the messageRag DTO never exposes message text, vectors or API keys", async () => {
    const sentinel = "S148_SECRET_MESSAGE_TEXT"
    const { useCase } = buildUseCase({
      settings: {
        embeddings_provider: "openai-compatible",
        embeddings_provider_instance_id: "inst-1",
        embeddings_model_openai_compatible: "text-embedding-3-small",
        embeddings_message_rag_enabled: "true",
        [MESSAGE_RAG_STATE_KEY]: JSON.stringify(COMPLETED_MESSAGE_RAG_STATE),
        message_text: sentinel,
        chunk_text: sentinel,
        vector: sentinel,
        provider_api_key: sentinel,
      },
      messageIndexed: 1,
      messageMissing: 2,
    })

    const result = await useCase.execute()

    expect(JSON.stringify(result)).not.toContain(sentinel)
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

describe("resolveEmbeddingConfig retry policy", () => {
  const target = {
    embeddings_provider: "ollama",
    embeddings_model_ollama: "nomic-embed-text",
  }

  it("exposes default retry settings when the keys are absent", async () => {
    const result = await resolveEmbeddingConfig(buildSettings(target))

    expect(result).toMatchObject({
      retry: { enabled: true, maxAttempts: 3 },
    })
  })

  it.each([
    ["maybe", "abc", true, 3],
    ["false", "5", false, 5],
    ["true", "0", true, 1],
    ["true", "99", true, 5],
  ])(
    "reads retry enabled=%s and maxAttempts=%s as enabled=%s maxAttempts=%s",
    async (enabledRaw, attemptsRaw, enabled, maxAttempts) => {
      const result = await resolveEmbeddingConfig(
        buildSettings({
          ...target,
          embeddings_retry_enabled: enabledRaw,
          embeddings_retry_max_attempts: attemptsRaw,
        }),
      )

      expect(result).toMatchObject({ retry: { enabled, maxAttempts } })
    },
  )
})

describe("parseEmbeddingRemoteReindexLimit", () => {
  it.each([
    ["absent", undefined, 200],
    ["null", null, 200],
    ["abc", "abc", 200],
    ["12.5", "12.5", 200],
    ["empty", "", 200],
    ["0", "0", 1],
    ["-5", "-5", 1],
    ["999999", "999999", 10000],
    ["350", "350", 350],
  ] as const)(
    "reads %s as %i",
    (_label, raw, expected) => {
      expect(parseEmbeddingRemoteReindexLimit(raw)).toBe(expected)
    },
  )
})
