import { describe, expect, it, vi } from "vitest"

import type {
  ProviderInstanceRecord,
  ProviderInstanceRepository,
} from "../../../domain/ports/provider-instance.repository"
import type { EmbeddingRepository } from "../../../domain/ports/embedding.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type {
  ProviderPort,
  ProviderRegistry,
} from "../../../domain/ports/provider.port"
import { Memory } from "../../../domain/entities/memory.entity"
import {
  DETERMINISTIC_EMBEDDING_MODEL,
  createDeterministicEmbeddingProvider,
} from "../../../test-utils/deterministic-embedding"
import { MemoryEmbeddingService } from "./memory-embedding.service"

const now = new Date("2026-11-21T12:00:00.000Z")

const mkMemory = (
  overrides: {
    id?: string
    title?: string
    description?: string
    actor?: string
  } = {},
): Memory =>
  Memory.create({
    id: overrides.id ?? "mem-1",
    conversationId: "conv-1",
    actor: overrides.actor ?? "Nadie",
    title: overrides.title ?? "El dragón escupe fuego",
    description: overrides.description ?? "En el bosque.",
    priority: 5,
    createdBy: "assistant",
    updatedBy: "system",
    createdAt: now,
    updatedAt: now,
  })

const buildRepository = (): EmbeddingRepository =>
  ({
    upsert: vi.fn(async () => {}),
    findByMemoryIds: vi.fn(async () => []),
    deleteByMemoryId: vi.fn(async () => {}),
    deleteByMemoryIds: vi.fn(async () => {}),
    listMissingForConversation: vi.fn(async () => []),
    countStatus: vi.fn(async () => ({ indexed: 0, missing: 0 })),
    countStatusGlobal: vi.fn(async () => ({ indexed: 0, missing: 0 })),
  }) as EmbeddingRepository

const buildMemoryRepository = (memories: Memory[] = []) => {
  const store = new Map(memories.map((memory) => [memory.id, memory]))
  const repository = {
    findById: vi.fn(async (id: string) => store.get(id) ?? null),
    findByIds: vi.fn(async (ids: string[]) =>
      ids
        .map((id) => store.get(id))
        .filter((memory): memory is Memory => memory !== undefined),
    ),
    findByConversationId: vi.fn(async () => []),
    create: vi.fn(async (memory: Memory) => memory),
    update: vi.fn(async (memory: Memory) => memory),
    deleteById: vi.fn(async () => {}),
  } as unknown as MemoryRepository
  return { repository, store }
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
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
})

const buildInstanceRepository = (
  instances: Record<string, ProviderInstanceRecord> = {},
): ProviderInstanceRepository => ({
  list: vi.fn(async () => Object.values(instances)),
  findById: vi.fn(async (id) => instances[id] ?? null),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(async () => {}),
})

const buildRegistry = (adapter: ProviderPort | null): ProviderRegistry => ({
  listRegistered: () => ["ollama", "openai-compatible"],
  getAdapter: vi.fn(async () => adapter),
  createAdapter: vi.fn(() => adapter as ProviderPort),
})

const config = {
  provider: "ollama" as const,
  providerInstanceId: null,
  model: DETERMINISTIC_EMBEDDING_MODEL,
  dimension: 8,
}

const buildService = (
  adapter: ProviderPort | null,
  repository = buildRepository(),
  options: {
    registry?: ProviderRegistry
    instanceRepository?: ProviderInstanceRepository
    memories?: Memory[]
  } = {},
) => {
  const memoryRepository = buildMemoryRepository(options.memories)
  const service = new MemoryEmbeddingService({
    repository,
    registry: options.registry ?? buildRegistry(adapter),
    providerInstanceRepository:
      options.instanceRepository ?? buildInstanceRepository(),
    memoryRepository: memoryRepository.repository,
  })
  return { service, memoryRepository }
}

describe("MemoryEmbeddingService", () => {
  it("persists an L2-normalized vector with the active provider/model/dimension", async () => {
    const repository = buildRepository()
    const adapter: ProviderPort = {
      validateConnection: async () => "available",
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      async *generateStreaming() {},
      embed: vi.fn(async () => ({
        vectors: [[3, 4]],
        model: "nomic-embed-text",
        dimension: 2,
      })),
    }
    const memory = mkMemory()
    const { service } = buildService(adapter, repository, {
      memories: [memory],
    })

    const record = await service.embedMemory({
      memory,
      config: { ...config, dimension: 2 },
    })

    expect(record).not.toBeNull()
    expect(repository.upsert).toHaveBeenCalledTimes(1)
    const persisted = vi.mocked(repository.upsert).mock.calls[0]![0]
    expect(persisted).toMatchObject({
      memoryId: "mem-1",
      provider: "ollama",
      model: "nomic-embed-text",
      dimension: 2,
      textHash: service.textHash(memory),
    })
    expect(persisted.vector).toBeInstanceOf(Float32Array)
    expect(persisted.vector[0]).toBeCloseTo(0.6, 6)
    expect(persisted.vector[1]).toBeCloseTo(0.8, 6)
  })

  it("persists the provider dimension when the active dimension is not known yet", async () => {
    const repository = buildRepository()
    const adapter: ProviderPort = {
      validateConnection: async () => "available",
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      async *generateStreaming() {},
      embed: vi.fn(async () => ({
        vectors: [[3, 4]],
        model: "nomic-embed-text",
        dimension: 2,
      })),
    }
    const memory = mkMemory()
    const { service } = buildService(adapter, repository, {
      memories: [memory],
    })

    const record = await service.embedMemory({
      memory,
      config: { ...config, dimension: null },
    })

    expect(record).not.toBeNull()
    expect(repository.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ dimension: 2 }),
    )
  })

  it("hashes title + description and ignores the actor", () => {
    const { service } = buildService(createDeterministicEmbeddingProvider())
    const base = mkMemory({ actor: "Nadie" })
    const otherActor = mkMemory({ actor: "Lyra" })
    const otherTitle = mkMemory({ title: "El wyrm exhala llamas" })
    const otherDescription = mkMemory({ description: "En la arboleda." })

    expect(service.textHash(base)).toBe(service.textHash(base))
    expect(service.textHash(base)).toBe(service.textHash(otherActor))
    expect(service.textHash(base)).not.toBe(service.textHash(otherTitle))
    expect(service.textHash(base)).not.toBe(service.textHash(otherDescription))
  })

  it("returns null without persisting when the provider has no embed method", async () => {
    const repository = buildRepository()
    const memory = mkMemory()
    const { service } = buildService(
      createDeterministicEmbeddingProvider({ missingEmbed: true }),
      repository,
      { memories: [memory] },
    )

    await expect(
      service.embedMemory({ memory, config }),
    ).resolves.toBeNull()
    expect(repository.upsert).not.toHaveBeenCalled()
  })

  it("swallows provider failures and leaves the memory without a vector", async () => {
    const repository = buildRepository()
    const memory = mkMemory()
    const { service } = buildService(
      createDeterministicEmbeddingProvider({ fail: true }),
      repository,
      { memories: [memory] },
    )

    await expect(
      service.embedMemory({ memory, config }),
    ).resolves.toBeNull()
    expect(repository.upsert).not.toHaveBeenCalled()
  })

  it("swallows timeouts reported by the provider", async () => {
    const repository = buildRepository()
    const timeout: ProviderPort = {
      validateConnection: async () => "available",
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      async *generateStreaming() {},
      embed: vi.fn(async () => {
        throw new Error("timed out")
      }),
    }
    const memory = mkMemory()
    const { service } = buildService(timeout, repository, {
      memories: [memory],
    })

    await expect(
      service.embedMemory({ memory, config }),
    ).resolves.toBeNull()
    expect(repository.upsert).not.toHaveBeenCalled()
  })

  it("rejects a vector whose dimension differs from the active config", async () => {
    const repository = buildRepository()
    const adapter: ProviderPort = {
      validateConnection: async () => "available",
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      async *generateStreaming() {},
      embed: vi.fn(async () => ({
        vectors: [[1, 0]],
        model: "nomic-embed-text",
        dimension: 2,
      })),
    }
    const memory = mkMemory()
    const { service } = buildService(adapter, repository, {
      memories: [memory],
    })

    await expect(
      service.embedMemory({ memory, config }),
    ).resolves.toBeNull()
    expect(repository.upsert).not.toHaveBeenCalled()
  })

  it("returns a normalized query vector and null when the provider fails", async () => {
    const { service } = buildService(createDeterministicEmbeddingProvider())
    const vector = await service.embedQuery({
      text: "El wyrm exhala llamas",
      config,
    })

    expect(vector).toBeInstanceOf(Float32Array)
    const norm = Math.sqrt(
      [...(vector ?? [])].reduce((sum, value) => sum + value * value, 0),
    )
    expect(norm).toBeCloseTo(1, 6)

    const failing = buildService(
      createDeterministicEmbeddingProvider({ fail: true }),
    ).service
    await expect(
      failing.embedQuery({ text: "El wyrm exhala llamas", config }),
    ).resolves.toBeNull()
  })

  it("refuses an instance whose kind differs from the config provider", async () => {
    const embed = vi.fn(async () => ({
      vectors: [[3, 4]],
      model: DETERMINISTIC_EMBEDDING_MODEL,
      dimension: 2,
    }))
    const adapter: ProviderPort = {
      validateConnection: async () => "available",
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      async *generateStreaming() {},
      embed,
    }
    const createAdapter = vi.fn(() => adapter)
    const registry: ProviderRegistry = {
      listRegistered: () => ["ollama", "openai-compatible"],
      getAdapter: vi.fn(async () => adapter),
      createAdapter,
    }
    const instanceRepository = buildInstanceRepository({
      "inst-1": buildInstance("inst-1", "openai-compatible"),
    })
    const memory = mkMemory()
    const { service } = buildService(adapter, buildRepository(), {
      registry,
      instanceRepository,
      memories: [memory],
    })
    const mismatchedConfig = {
      ...config,
      provider: "ollama" as const,
      providerInstanceId: "inst-1",
    }

    await expect(
      service.embedTexts({
        texts: ["El dragón escupe fuego"],
        config: mismatchedConfig,
      }),
    ).resolves.toBeNull()
    await expect(
      service.embedMemory({
        memory,
        config: mismatchedConfig,
      }),
    ).resolves.toBeNull()

    expect(createAdapter).not.toHaveBeenCalled()
    expect(embed).not.toHaveBeenCalled()
  })

  describe("conditional write against the create/edit race", () => {
    const buildEmbedAdapter = (): ProviderPort => ({
      validateConnection: async () => "available",
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      async *generateStreaming() {},
      embed: vi.fn(async (input) => ({
        vectors: input.texts.map(() => [3, 4]),
        model: DETERMINISTIC_EMBEDDING_MODEL,
        dimension: 2,
      })),
    })

    it("re-reads the memory and persists when the text did not change", async () => {
      const repository = buildRepository()
      const memory = mkMemory()
      const { service, memoryRepository } = buildService(
        buildEmbedAdapter(),
        repository,
        { memories: [memory] },
      )

      const record = await service.embedMemory({
        memory,
        config: { ...config, dimension: 2 },
      })

      expect(record).not.toBeNull()
      expect(memoryRepository.repository.findById).toHaveBeenCalledWith(
        "mem-1",
      )
      expect(repository.upsert).toHaveBeenCalledTimes(1)
    })

    it("drops the vector when the text changed before the write", async () => {
      const repository = buildRepository()
      const snapshot = mkMemory()
      const current = mkMemory({ title: "El wyrm exhala llamas" })
      const { service } = buildService(buildEmbedAdapter(), repository, {
        memories: [current],
      })

      await expect(
        service.embedMemory({
          memory: snapshot,
          config: { ...config, dimension: 2 },
        }),
      ).resolves.toBeNull()
      expect(repository.upsert).not.toHaveBeenCalled()
    })

    it("drops the vector when the memory was deleted before the write", async () => {
      const repository = buildRepository()
      const snapshot = mkMemory()
      const { service } = buildService(buildEmbedAdapter(), repository, {
        memories: [],
      })

      await expect(
        service.embedMemory({
          memory: snapshot,
          config: { ...config, dimension: 2 },
        }),
      ).resolves.toBeNull()
      expect(repository.upsert).not.toHaveBeenCalled()
    })

    it("keeps the vector when only the actor changed", async () => {
      const repository = buildRepository()
      const snapshot = mkMemory({ actor: "Nadie" })
      const current = mkMemory({ actor: "Lyra" })
      const { service, memoryRepository } = buildService(
        buildEmbedAdapter(),
        repository,
        { memories: [current] },
      )

      await expect(
        service.embedMemory({
          memory: snapshot,
          config: { ...config, dimension: 2 },
        }),
      ).resolves.toBeInstanceOf(Object)
      expect(memoryRepository.repository.findById).toHaveBeenCalledWith(
        "mem-1",
      )
      expect(repository.upsert).toHaveBeenCalledTimes(1)
    })
  })
})
