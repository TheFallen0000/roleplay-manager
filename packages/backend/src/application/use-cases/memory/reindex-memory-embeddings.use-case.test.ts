import { describe, expect, it, vi } from "vitest"

import { Conversation } from "../../../domain/entities/conversation.entity"
import { Memory } from "../../../domain/entities/memory.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type {
  EmbeddingRepository,
  EmbeddingTarget,
  MemoryEmbeddingRecord,
} from "../../../domain/ports/embedding.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import {
  DETERMINISTIC_EMBEDDING_DIMENSION,
  DETERMINISTIC_EMBEDDING_MODEL,
  embeddingVectorForText,
} from "../../../test-utils/deterministic-embedding"
import type { MemoryEmbeddingService } from "../../../application/services/embedding/memory-embedding.service"
import { ReindexMemoryEmbeddingsUseCase } from "./reindex-memory-embeddings.use-case"

const now = new Date("2026-11-21T12:00:00.000Z")

const target: EmbeddingTarget & { provider: string } = {
  provider: "ollama",
  model: DETERMINISTIC_EMBEDDING_MODEL,
  dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
}

const runtimeConfig = {
  providerInstanceId: null,
  ...target,
}

const mkConversation = (id: string): Conversation =>
  Conversation.create({
    id,
    versionId: "ver-1",
    title: null,
    titleSource: null,
    model: "llama3",
    provider: "ollama",
    providerInstanceId: null,
    recentMessageCount: 20,
    summaryFrequency: 20,
    contextWindow: 8_000,
    compactionThreshold: 80,
    temperature: 0.7,
    maxTokens: 2_048,
    topP: 0.9,
    frequencyPenalty: 0,
    presencePenalty: 0,
    stopSequences: [],
    memoryProposalMode: "auto",
    createdAt: now,
    updatedAt: now,
  })

const mkMemory = (
  conversationId: string,
  index: number,
  overrides: { title?: string; description?: string } = {},
): Memory =>
  Memory.reconstruct({
    id: `${conversationId}-mem-${String(index).padStart(2, "0")}`,
    conversationId,
    actor: "Nadie",
    title: overrides.title ?? `El dragón escupe fuego ${index}`,
    description: overrides.description ?? ".",
    priority: 5,
    createdBy: "assistant",
    updatedBy: "system",
    createdAt: now,
    updatedAt: now,
  })

const buildConversationRepository = (
  conversationIds: string[],
): ConversationRepository => ({
  create: vi.fn(async (conversation) => conversation),
  findById: vi.fn(async (id) =>
    conversationIds.includes(id) ? mkConversation(id) : null,
  ),
  list: vi.fn(async () => conversationIds.map(mkConversation)),
  listByCharacterId: vi.fn(async () => []),
  listByCharacterIds: vi.fn(async () => []),
  existsByAssetId: vi.fn(async () => false),
  update: vi.fn(async (conversation) => conversation),
  updateSettings: vi.fn(async (_id, _settings) => mkConversation(conversationIds[0]!)),
  clearProviderInstanceId: vi.fn(async () => {}),
})

const buildMemoryRepository = (
  byConversation: Map<string, Memory[]>,
  current: Map<string, Memory>,
) => {
  const findByIds = vi.fn(async (ids: string[]) =>
    ids
      .map((id) => current.get(id))
      .filter((memory): memory is Memory => memory !== undefined),
  )
  const repository = {
    findById: vi.fn(async (id: string) => current.get(id) ?? null),
    findByConversationId: vi.fn(
      async (conversationId: string) => byConversation.get(conversationId) ?? [],
    ),
    findByIds,
    create: vi.fn(async (memory: Memory) => memory),
    update: vi.fn(async (memory: Memory) => memory),
    deleteById: vi.fn(async () => {}),
  } as unknown as MemoryRepository
  return { repository, findByIds }
}

const buildFakeHash = (memory: Pick<Memory, "title" | "description">): string =>
  `${memory.title}\n${memory.description}`

const buildEmbeddingService = () => {
  const textHash = vi.fn((memory: Pick<Memory, "title" | "description">) =>
    buildFakeHash(memory),
  )
  const embedTexts = vi.fn(
    async (input: { texts: string[] }) => ({
      vectors: input.texts.map((text) =>
        Float32Array.from(embeddingVectorForText(text)),
      ),
      dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
    }),
  )
  return {
    textHash,
    embedTexts,
    embedQuery: vi.fn(),
    embedMemory: vi.fn(),
  }
}

const buildSettings = (stored: Record<string, string | null> = {}) => {
  const values = { ...stored }
  const settings: SettingsRepository = {
    get: vi.fn(async (key) => values[key] ?? null),
    getMany: vi.fn(async () => values),
    set: vi.fn(async (key, value) => {
      values[key] = value
    }),
    setMany: vi.fn(async (entries) => {
      Object.assign(values, entries)
    }),
  }
  return { settings, values }
}

const matchesTarget = (
  row: MemoryEmbeddingRecord,
  embeddingTarget: EmbeddingTarget,
): boolean =>
  embeddingTarget.dimension !== null &&
  row.provider === embeddingTarget.provider &&
  row.model === embeddingTarget.model &&
  row.dimension === embeddingTarget.dimension

type FakeEmbeddingRepository = EmbeddingRepository & {
  countStatusGlobal: ReturnType<typeof vi.fn>
}

const buildEmbeddingRepository = (
  current: Map<string, Memory>,
  rows: MemoryEmbeddingRecord[],
): FakeEmbeddingRepository => {
  const countStatusGlobal = vi.fn(async (embeddingTarget: EmbeddingTarget) => {
    const memories = [...current.values()]
    if (embeddingTarget.dimension === null) {
      return { indexed: 0, missing: memories.length }
    }
    const indexed = memories.filter((memory) =>
      rows.some(
        (row) =>
          row.memoryId === memory.id && matchesTarget(row, embeddingTarget),
      ),
    ).length
    return { indexed, missing: memories.length - indexed }
  })
  const countStatus = vi.fn(async () => ({ indexed: 0, missing: 0 }))
  const repository = {
    upsert: vi.fn(async (record) => {
      const index = rows.findIndex((row) => row.memoryId === record.memoryId)
      const next: MemoryEmbeddingRecord = {
        ...record,
        createdAt: now,
        updatedAt: now,
      }
      if (index >= 0) rows[index] = next
      else rows.push(next)
    }),
    findByMemoryIds: vi.fn(async (ids) =>
      rows.filter((row) => ids.includes(row.memoryId)),
    ),
    deleteByMemoryId: vi.fn(async () => {}),
    deleteByMemoryIds: vi.fn(async () => {}),
    listMissingForConversation: vi.fn(
      async (conversationId, embeddingTarget) => {
        const memories = [...current.values()].filter(
          (memory) => memory.conversationId === conversationId,
        )
        return memories
          .filter(
            (memory) =>
              !rows.some(
                (row) =>
                  row.memoryId === memory.id &&
                  matchesTarget(row, embeddingTarget),
              ),
          )
          .map((memory) => memory.id)
      },
    ),
    countStatus,
    countStatusGlobal,
  } as unknown as FakeEmbeddingRepository
  return repository
}

const buildUseCase = (params: {
  conversations: Record<string, Memory[]>
  rows?: MemoryEmbeddingRecord[]
  service?: ReturnType<typeof buildEmbeddingService>
  config?: typeof runtimeConfig | null
  storedSettings?: Record<string, string | null>
  locality?: "local" | "remote" | null
  remoteLimit?: number
}) => {
  const conversationIds = Object.keys(params.conversations)
  const byConversation = new Map(Object.entries(params.conversations))
  const current = new Map(
    Object.values(params.conversations)
      .flat()
      .map((memory) => [memory.id, memory]),
  )
  const rows = params.rows ?? []
  const service = params.service ?? buildEmbeddingService()
  const { settings, values } = buildSettings(params.storedSettings)
  const memoryRepository = buildMemoryRepository(byConversation, current)
  const embeddingRepository = buildEmbeddingRepository(current, rows)
  const useCase = new ReindexMemoryEmbeddingsUseCase({
    conversationRepository: buildConversationRepository(conversationIds),
    memoryRepository: memoryRepository.repository,
    embeddingRepository,
    embeddingService: service as unknown as MemoryEmbeddingService,
    settings,
    resolveConfig: vi.fn(async () =>
      "config" in params ? params.config ?? null : runtimeConfig,
    ),
    ...(params.locality !== undefined
      ? { resolveLocality: vi.fn(async () => params.locality ?? null) }
      : {}),
    ...(params.remoteLimit !== undefined
      ? { resolveRemoteLimit: vi.fn(async () => params.remoteLimit!) }
      : {}),
  })
  return {
    useCase,
    service,
    embeddingRepository,
    memoryRepository,
    settings,
    values,
    rows,
    current,
  }
}

const validRow = (
  memory: Memory,
  embeddingTarget: EmbeddingTarget = target,
): MemoryEmbeddingRecord => ({
  memoryId: memory.id,
  provider: embeddingTarget.provider,
  model: embeddingTarget.model,
  dimension:
    embeddingTarget.dimension ?? DETERMINISTIC_EMBEDDING_DIMENSION,
  vector: Float32Array.from(
    embeddingVectorForText(`${memory.title}\n${memory.description}`),
  ),
  textHash: buildFakeHash(memory),
  createdAt: now,
  updatedAt: now,
})

describe("ReindexMemoryEmbeddingsUseCase", () => {
  it("reindexes every conversation and writes the dimension after the first correct embed", async () => {
    const conversationId = "conv-1"
    const memories = Array.from({ length: 34 }, (_, index) =>
      mkMemory(conversationId, index),
    )
    const { useCase, service, values, rows } = buildUseCase({
      conversations: { [conversationId]: memories },
      config: { ...runtimeConfig, dimension: null },
      storedSettings: { embeddings_provider: "ollama", embeddings_dimension: null },
    })

    const result = await useCase.execute()

    expect(result).toEqual({ indexed: 34, missing: 0, failed: 0 })
    expect(service.embedTexts).toHaveBeenCalledTimes(3)
    const batchSizes = service.embedTexts.mock.calls.map(
      (call) => call[0].texts.length,
    )
    expect(batchSizes).toEqual([16, 16, 2])
    expect(values.embeddings_dimension).toBe(
      String(DETERMINISTIC_EMBEDDING_DIMENSION),
    )
    expect(rows).toHaveLength(34)
    expect(
      rows.every(
        (row) => row.dimension === DETERMINISTIC_EMBEDDING_DIMENSION,
      ),
    ).toBe(true)
  })

  it("aggregates the final status once with countStatusGlobal instead of per conversation", async () => {
    const conv1 = "conv-1"
    const conv2 = "conv-2"
    const { useCase, service, embeddingRepository, current } = buildUseCase({
      conversations: {
        [conv1]: [mkMemory(conv1, 1), mkMemory(conv1, 2)],
        [conv2]: [mkMemory(conv2, 1), mkMemory(conv2, 2), mkMemory(conv2, 3)],
      },
    })
    embeddingRepository.countStatusGlobal.mockResolvedValueOnce({
      indexed: 4,
      missing: 1,
    })

    const result = await useCase.execute()

    expect(result).toEqual({ indexed: 5, missing: 1, failed: 0 })
    expect(current.size).toBe(5)
    expect(embeddingRepository.countStatusGlobal).toHaveBeenCalledTimes(1)
    expect(embeddingRepository.countStatusGlobal).toHaveBeenCalledWith(
      expect.objectContaining({ dimension: DETERMINISTIC_EMBEDDING_DIMENSION }),
    )
    expect(embeddingRepository.countStatus).not.toHaveBeenCalled()
    const embeddedTexts = service.embedTexts.mock.calls.flatMap(
      (call) => call[0].texts,
    )
    expect(embeddedTexts).toHaveLength(5)
  })

  it("re-embeds only rows whose text hash is stale", async () => {
    const conversationId = "conv-1"
    const memories = [
      mkMemory(conversationId, 1),
      mkMemory(conversationId, 2),
      mkMemory(conversationId, 3),
    ]
    const rows = [
      validRow(memories[0]!),
      { ...validRow(memories[1]!), textHash: "stale" },
      { ...validRow(memories[2]!), textHash: "stale" },
    ]
    const { useCase, service } = buildUseCase({
      conversations: { [conversationId]: memories },
      rows,
    })

    const result = await useCase.execute()

    expect(service.embedTexts).toHaveBeenCalledTimes(1)
    const texts = service.embedTexts.mock.calls[0]![0].texts
    expect(texts).toHaveLength(2)
    expect(texts).toEqual([
      `${memories[1]!.title}\n${memories[1]!.description}`,
      `${memories[2]!.title}\n${memories[2]!.description}`,
    ])
    expect(result).toEqual({ indexed: 2, missing: 0, failed: 0 })
  })

  it("keeps valid rows untouched and reports the global missing count", async () => {
    const conversationId = "conv-1"
    const memories = [mkMemory(conversationId, 1), mkMemory(conversationId, 2)]
    const rows = memories.map((memory) => validRow(memory))
    const { useCase, service, embeddingRepository } = buildUseCase({
      conversations: { [conversationId]: memories },
      rows,
    })

    const result = await useCase.execute()

    expect(service.embedTexts).not.toHaveBeenCalled()
    expect(embeddingRepository.upsert).not.toHaveBeenCalled()
    expect(embeddingRepository.countStatusGlobal).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ indexed: 0, missing: 0, failed: 0 })
  })

  it("counts a failed batch per memory and keeps reindexing the rest", async () => {
    const conversationId = "conv-1"
    const memories = Array.from({ length: 34 }, (_, index) =>
      mkMemory(conversationId, index),
    )
    const service = buildEmbeddingService()
    service.embedTexts
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce({
        vectors: memories.slice(16, 32).map((memory) =>
          Float32Array.from(
            embeddingVectorForText(`${memory.title}\n${memory.description}`),
          ),
        ),
        dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
      })
      .mockResolvedValueOnce({
        vectors: memories.slice(32).map((memory) =>
          Float32Array.from(
            embeddingVectorForText(`${memory.title}\n${memory.description}`),
          ),
        ),
        dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
      })
    const { useCase } = buildUseCase({
      conversations: { [conversationId]: memories },
      service,
    })

    const result = await useCase.execute()

    expect(service.embedTexts).toHaveBeenCalledTimes(3)
    expect(result).toEqual({ indexed: 18, missing: 16, failed: 16 })
  })

  it("marks every memory missing when the active dimension is unknown", async () => {
    const conversationId = "conv-1"
    const memories = [mkMemory(conversationId, 1), mkMemory(conversationId, 2)]
    const { useCase, embeddingRepository } = buildUseCase({
      conversations: { [conversationId]: memories },
      config: { ...runtimeConfig, dimension: null },
    })

    await useCase.execute()

    expect(embeddingRepository.listMissingForConversation).toHaveBeenCalledWith(
      conversationId,
      expect.objectContaining({ dimension: null }),
    )
  })

  it("counts a vector whose length differs from the active dimension as failed", async () => {
    const conversationId = "conv-1"
    const memories = [mkMemory(conversationId, 1)]
    const service = buildEmbeddingService()
    service.embedTexts.mockResolvedValueOnce({
      vectors: [Float32Array.from([1, 0, 0])],
      dimension: 3,
    })
    const { useCase, embeddingRepository } = buildUseCase({
      conversations: { [conversationId]: memories },
      service,
    })

    const result = await useCase.execute()

    expect(result).toEqual({ indexed: 0, missing: 1, failed: 1 })
    expect(embeddingRepository.upsert).not.toHaveBeenCalled()
  })

  it("does nothing when embeddings are not configured", async () => {
    const conv1 = "conv-1"
    const conv2 = "conv-2"
    const { useCase, service, embeddingRepository } = buildUseCase({
      conversations: {
        [conv1]: [mkMemory(conv1, 1), mkMemory(conv1, 2)],
        [conv2]: [mkMemory(conv2, 1)],
      },
      config: null,
    })

    const result = await useCase.execute()

    expect(service.embedTexts).not.toHaveBeenCalled()
    expect(embeddingRepository.upsert).not.toHaveBeenCalled()
    expect(embeddingRepository.countStatusGlobal).not.toHaveBeenCalled()
    expect(result).toEqual({ indexed: 0, missing: 3, failed: 0 })
  })

  it("reports cumulative progress after every batch", async () => {
    const conversationId = "conv-1"
    const memories = Array.from({ length: 34 }, (_, index) =>
      mkMemory(conversationId, index),
    )
    const onProgress = vi.fn()
    const { useCase } = buildUseCase({
      conversations: { [conversationId]: memories },
    })

    await useCase.execute({ onProgress })

    expect(onProgress.mock.calls.map((call) => call[0])).toEqual([
      { indexed: 16, failed: 0 },
      { indexed: 32, failed: 0 },
      { indexed: 34, failed: 0 },
    ])
  })

  it("stops between batches when shouldStop turns true", async () => {
    const conversationId = "conv-1"
    const memories = Array.from({ length: 34 }, (_, index) =>
      mkMemory(conversationId, index),
    )
    const { useCase, service } = buildUseCase({
      conversations: { [conversationId]: memories },
    })
    let batches = 0
    const shouldStop = vi.fn(() => batches >= 1)
    const onProgress = vi.fn(() => {
      batches += 1
    })

    const result = await useCase.execute({ onProgress, shouldStop })

    expect(service.embedTexts).toHaveBeenCalledTimes(1)
    expect(shouldStop).toHaveBeenCalled()
    expect(result).toEqual({ indexed: 16, missing: 18, failed: 0 })
  })

  it("re-reads the batch once and skips memories edited or deleted after the snapshot", async () => {
    const conversationId = "conv-1"
    const memories = [
      mkMemory(conversationId, 1),
      mkMemory(conversationId, 2),
      mkMemory(conversationId, 3),
    ]
    const { useCase, service, memoryRepository, current, rows } = buildUseCase({
      conversations: { [conversationId]: memories },
    })
    service.embedTexts.mockImplementationOnce(async (input) => {
      const edited = current.get(memories[2]!.id)!
      current.set(
        memories[2]!.id,
        edited.update({ title: "El wyrm exhala llamas" }, "user"),
      )
      current.delete(memories[1]!.id)
      return {
        vectors: input.texts.map((text) =>
          Float32Array.from(embeddingVectorForText(text)),
        ),
        dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
      }
    })

    const result = await useCase.execute()

    expect(memoryRepository.findByIds).toHaveBeenCalledTimes(1)
    expect(memoryRepository.findByIds).toHaveBeenCalledWith(
      memories.map((memory) => memory.id),
    )
    expect(rows.map((row) => row.memoryId)).toEqual([memories[0]!.id])
    expect(result).toEqual({ indexed: 1, missing: 1, failed: 0 })
  })

  it("re-reads once per batch instead of once per memory", async () => {
    const conversationId = "conv-1"
    const memories = Array.from({ length: 34 }, (_, index) =>
      mkMemory(conversationId, index),
    )
    const { useCase, memoryRepository } = buildUseCase({
      conversations: { [conversationId]: memories },
    })

    await useCase.execute()

    expect(memoryRepository.findByIds).toHaveBeenCalledTimes(3)
  })

  it("forwards the reindex retry profile and shouldStop to embedTexts", async () => {
    const conversationId = "conv-1"
    const { useCase, service } = buildUseCase({
      conversations: {
        [conversationId]: [mkMemory(conversationId, 1)],
      },
    })
    const shouldStop = vi.fn(() => false)

    await useCase.execute({ shouldStop })

    expect(service.embedTexts).toHaveBeenCalledWith(
      expect.objectContaining({ texts: expect.any(Array) }),
      expect.objectContaining({ profile: "reindex", shouldStop }),
    )
  })

  describe("remote reindex memory limit", () => {
    const conversationId = "conv-1"

    it("truncates the last batch so a remote run processes exactly the limit", async () => {
      const memories = Array.from({ length: 500 }, (_, index) =>
        mkMemory(conversationId, index),
      )
      const { useCase, service, rows } = buildUseCase({
        conversations: { [conversationId]: memories },
        locality: "remote",
        remoteLimit: 200,
      })

      const result = await useCase.execute()

      expect(result).toEqual({
        indexed: 200,
        missing: 300,
        failed: 0,
        limitReached: true,
      })
      expect(result.indexed + result.failed).toBe(200)
      expect(rows).toHaveLength(200)
      expect(service.embedTexts).toHaveBeenCalledTimes(13)
      const batchSizes = service.embedTexts.mock.calls.map(
        (call) => call[0].texts.length,
      )
      expect(batchSizes.slice(0, 12)).toEqual(Array(12).fill(16))
      expect(batchSizes[12]).toBe(8)
    })

    it("does not report limitReached when the limit exactly covers all pending memories", async () => {
      const memories = Array.from({ length: 200 }, (_, index) =>
        mkMemory(conversationId, index),
      )
      const { useCase, service } = buildUseCase({
        conversations: { [conversationId]: memories },
        locality: "remote",
        remoteLimit: 200,
      })

      const result = await useCase.execute()

      expect(result).toEqual({
        indexed: 200,
        missing: 0,
        failed: 0,
        limitReached: false,
      })
      expect(service.embedTexts).toHaveBeenCalledTimes(13)
    })

    it("does not apply the limit to a local target", async () => {
      const memories = Array.from({ length: 40 }, (_, index) =>
        mkMemory(conversationId, index),
      )
      const { useCase, service } = buildUseCase({
        conversations: { [conversationId]: memories },
        locality: "local",
        remoteLimit: 5,
      })

      const result = await useCase.execute()

      expect(result.indexed).toBe(40)
      expect(result.failed).toBe(0)
      expect(result.missing).toBe(0)
      expect(result.limitReached ?? false).toBe(false)
      expect(service.embedTexts).toHaveBeenCalledTimes(3)
    })

    it("counts a failed batch against the remote limit", async () => {
      const memories = Array.from({ length: 20 }, (_, index) =>
        mkMemory(conversationId, index),
      )
      const service = buildEmbeddingService()
      service.embedTexts.mockResolvedValueOnce(null as never)
      const { useCase } = buildUseCase({
        conversations: { [conversationId]: memories },
        service,
        locality: "remote",
        remoteLimit: 16,
      })

      const result = await useCase.execute()

      expect(service.embedTexts).toHaveBeenCalledTimes(1)
      expect(result).toEqual({
        indexed: 0,
        failed: 16,
        missing: 20,
        limitReached: true,
      })
      expect(result.indexed + result.failed).toBeLessThanOrEqual(16)
    })

    it("reprocesses stale rows and charges them against the remote limit", async () => {
      const memories = [
        mkMemory(conversationId, 1),
        mkMemory(conversationId, 2),
        mkMemory(conversationId, 3),
      ]
      const rows = [
        validRow(memories[0]!),
        { ...validRow(memories[1]!), textHash: "stale" },
      ]
      const { useCase, service } = buildUseCase({
        conversations: { [conversationId]: memories },
        rows,
        locality: "remote",
        remoteLimit: 1,
      })

      const result = await useCase.execute()

      expect(service.embedTexts).toHaveBeenCalledTimes(1)
      expect(service.embedTexts.mock.calls[0]![0].texts).toEqual([
        `${memories[1]!.title}\n${memories[1]!.description}`,
      ])
      expect(result).toEqual({
        indexed: 1,
        missing: 1,
        failed: 0,
        limitReached: true,
      })
    })
  })
})
