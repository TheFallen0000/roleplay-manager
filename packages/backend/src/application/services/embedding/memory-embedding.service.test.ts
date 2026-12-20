import { afterEach, describe, expect, it, vi } from "vitest"

import type { Logger } from "../../../domain/ports/logger.port"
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
  failTransientlyBeforeSuccess,
  failWith,
  fakeEmbed,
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
    logger?: Logger
    sleep?: (ms: number) => Promise<void>
    random?: () => number
  } = {},
) => {
  const memoryRepository = buildMemoryRepository(options.memories)
  const service = new MemoryEmbeddingService({
    repository,
    registry: options.registry ?? buildRegistry(adapter),
    providerInstanceRepository:
      options.instanceRepository ?? buildInstanceRepository(),
    memoryRepository: memoryRepository.repository,
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.random ? { random: options.random } : {}),
  })
  return { service, memoryRepository }
}

const buildEmbedAdapter = (embed: ProviderPort["embed"]): ProviderPort => ({
  validateConnection: async () => "available",
  listModels: async () => ({ models: [], manualEntryRequired: false }),
  async *generateStreaming() {},
  embed: vi.fn(embed),
})

const buildLogger = () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  }
  vi.mocked(logger.child).mockReturnValue(logger as unknown as Logger)
  return logger as unknown as Logger & typeof logger
}

const makeEmbeddingError = async (
  kind: "transient" | "invalid-response" | "permanent",
  message: string,
  httpStatus: number | null,
): Promise<Error> => {
  const errors = (await import("../../../domain/errors")) as unknown as {
    EmbeddingProviderError?: new (
      kind: "transient" | "invalid-response" | "permanent",
      message: string,
      httpStatus?: number | null,
    ) => Error
  }
  if (!errors.EmbeddingProviderError) {
    throw new Error("EmbeddingProviderError is not exported from domain/errors")
  }
  return new errors.EmbeddingProviderError(kind, message, httpStatus)
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolver, rejecter) => {
    resolve = resolver
    reject = rejecter
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = async (turns = 10): Promise<void> => {
  for (let index = 0; index < turns; index += 1) await Promise.resolve()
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

  describe("embedding retry guardrails", () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    const withRetry = (retry: { enabled: boolean; maxAttempts: number }) => ({
      ...config,
      retry,
    })

    it("retries a transient reindex failure up to maxAttempts and returns vectors when a later attempt succeeds", async () => {
      const adapter = createDeterministicEmbeddingProvider(
        failTransientlyBeforeSuccess(2),
      )
      const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
      const { service } = buildService(adapter, buildRepository(), {
        sleep,
        random: () => 0.5,
      })

      const result = await service.embedTexts(
        {
          texts: ["El dragón escupe fuego"],
          config: withRetry({ enabled: true, maxAttempts: 3 }),
        },
        { profile: "reindex" },
      )

      expect(adapter.embedCalls).toBe(3)
      expect(result).not.toBeNull()
      expect(result?.vectors).toHaveLength(1)
      expect(result?.dimension).toBe(8)
      expect(sleep).toHaveBeenCalledTimes(2)
    })

    it.each([
      ["permanent", 400],
      ["invalid-response", null],
    ] as const)(
      "does not retry %s embedding errors and degrades to null immediately",
      async (kind, httpStatus) => {
        const adapter = createDeterministicEmbeddingProvider(
          failWith(kind, httpStatus),
        )
        const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
        const { service } = buildService(adapter, buildRepository(), {
          sleep,
          random: () => 0.5,
        })

        const result = await service.embedTexts(
          {
            texts: ["texto sentinel"],
            config: withRetry({ enabled: true, maxAttempts: 5 }),
          },
          { profile: "reindex" },
        )

        expect(result).toBeNull()
        expect(adapter.embedCalls).toBe(1)
        expect(sleep).not.toHaveBeenCalled()
      },
    )

    it("does not retry transient timeouts without status in interactive eager and retrieval paths", async () => {
      const queryAdapter = createDeterministicEmbeddingProvider(
        failWith("transient", null),
      )
      const querySleep = vi.fn(async () => {})
      const queryService = buildService(
        queryAdapter,
        buildRepository(),
        { sleep: querySleep, random: () => 0.5 },
      ).service

      await expect(
        queryService.embedQuery({
          text: "consulta",
          config: withRetry({ enabled: true, maxAttempts: 5 }),
        }),
      ).resolves.toBeNull()
      expect(queryAdapter.embedCalls).toBe(1)
      expect(querySleep).not.toHaveBeenCalled()

      const memoryAdapter = createDeterministicEmbeddingProvider(
        failWith("transient", null),
      )
      const memorySleep = vi.fn(async () => {})
      const memory = mkMemory()
      const repository = buildRepository()
      const { service: memoryService } = buildService(
        memoryAdapter,
        repository,
        {
          memories: [memory],
          sleep: memorySleep,
          random: () => 0.5,
        },
      )

      await expect(
        memoryService.embedMemory({
          memory,
          config: withRetry({ enabled: true, maxAttempts: 5 }),
        }),
      ).resolves.toBeNull()
      expect(memoryAdapter.embedCalls).toBe(1)
      expect(memorySleep).not.toHaveBeenCalled()
      expect(repository.upsert).not.toHaveBeenCalled()
    })

    it.each([429, 503])(
      "retries interactive transient errors with status %s up to min(maxAttempts, 2)",
      async (status) => {
        const adapter = createDeterministicEmbeddingProvider(
          failWith("transient", status),
        )
        const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
        const { service } = buildService(adapter, buildRepository(), {
          sleep,
          random: () => 0.5,
        })

        await expect(
          service.embedQuery({
            text: "consulta",
            config: withRetry({ enabled: true, maxAttempts: 5 }),
          }),
        ).resolves.toBeNull()

        expect(adapter.embedCalls).toBe(2)
        expect(sleep).toHaveBeenCalledTimes(1)
        expect(vi.mocked(sleep).mock.calls[0]?.[0]).toBe(250)
      },
    )

    it("defaults to the interactive profile when embedTexts is called without one", async () => {
      const adapter = createDeterministicEmbeddingProvider(
        failWith("transient", 429),
      )
      const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
      const { service } = buildService(adapter, buildRepository(), {
        sleep,
        random: () => 0.5,
      })

      await expect(
        service.embedTexts({
          texts: ["texto"],
          config: withRetry({ enabled: true, maxAttempts: 5 }),
        }),
      ).resolves.toBeNull()

      expect(adapter.embedCalls).toBe(2)
      expect(vi.mocked(sleep).mock.calls.map((call) => call[0])).toEqual([250])
    })

    it("uses the full maxAttempts in the reindex profile", async () => {
      const adapter = createDeterministicEmbeddingProvider(
        failWith("transient", 429),
      )
      const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
      const { service } = buildService(adapter, buildRepository(), {
        sleep,
        random: () => 0.5,
      })

      await expect(
        service.embedTexts(
          {
            texts: ["texto"],
            config: withRetry({ enabled: true, maxAttempts: 5 }),
          },
          { profile: "reindex" },
        ),
      ).resolves.toBeNull()

      expect(adapter.embedCalls).toBe(5)
      expect(sleep).toHaveBeenCalledTimes(4)
    })

    it("makes a single attempt when retries are disabled by the kill-switch", async () => {
      const enabledAdapter = createDeterministicEmbeddingProvider(
        failWith("transient", 429),
      )
      const enabled = buildService(enabledAdapter, buildRepository(), {
        sleep: vi.fn(async () => {}),
        random: () => 0.5,
      }).service
      await enabled.embedTexts(
        {
          texts: ["texto"],
          config: withRetry({ enabled: true, maxAttempts: 5 }),
        },
        { profile: "reindex" },
      )
      expect(enabledAdapter.embedCalls).toBe(5)

      const disabledAdapter = createDeterministicEmbeddingProvider(
        failWith("transient", 429),
      )
      const disabledSleep = vi.fn(async () => {})
      const disabled = buildService(disabledAdapter, buildRepository(), {
        sleep: disabledSleep,
        random: () => 0.5,
      }).service
      await expect(
        disabled.embedTexts(
          {
            texts: ["texto"],
            config: withRetry({ enabled: false, maxAttempts: 5 }),
          },
          { profile: "reindex" },
        ),
      ).resolves.toBeNull()
      expect(disabledAdapter.embedCalls).toBe(1)
      expect(disabledSleep).not.toHaveBeenCalled()
    })

    it("uses exact exponential backoff delays with deterministic neutral jitter", async () => {
      vi.useFakeTimers()
      const adapter = createDeterministicEmbeddingProvider(
        failWith("transient", 429),
      )
      const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
      const random = vi.fn(() => 0.5)
      const { service } = buildService(adapter, buildRepository(), {
        sleep,
        random,
      })

      await expect(
        service.embedTexts(
          {
            texts: ["texto"],
            config: withRetry({ enabled: true, maxAttempts: 4 }),
          },
          { profile: "reindex" },
        ),
      ).resolves.toBeNull()

      expect(adapter.embedCalls).toBe(4)
      expect(vi.mocked(sleep).mock.calls.map((call) => call[0])).toEqual([
        500, 1000, 2000,
      ])
      expect(random).toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })

    it("stops retrying when shouldStop becomes true between attempts", async () => {
      const adapter = createDeterministicEmbeddingProvider(
        failWith("transient", 429),
      )
      const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
      const { service } = buildService(adapter, buildRepository(), {
        sleep,
        random: () => 0.5,
      })

      await expect(
        service.embedTexts(
          {
            texts: ["texto"],
            config: withRetry({ enabled: true, maxAttempts: 5 }),
          },
          { profile: "reindex", shouldStop: () => true },
        ),
      ).resolves.toBeNull()

      expect(adapter.embedCalls).toBe(1)
      expect(sleep).not.toHaveBeenCalled()
    })

    it("stops retrying when shouldStop becomes true during the sleep", async () => {
      const adapter = createDeterministicEmbeddingProvider(
        failWith("transient", 429),
      )
      let stopped = false
      const sleep: (ms: number) => Promise<void> = vi.fn(async () => {
        stopped = true
      })
      const { service } = buildService(adapter, buildRepository(), {
        sleep,
        random: () => 0.5,
      })

      await expect(
        service.embedTexts(
          {
            texts: ["texto"],
            config: withRetry({ enabled: true, maxAttempts: 3 }),
          },
          { profile: "reindex", shouldStop: () => stopped },
        ),
      ).resolves.toBeNull()

      expect(adapter.embedCalls).toBe(1)
      expect(sleep).toHaveBeenCalledTimes(1)
    })

    it("does not abort an in-flight interactive request at the deadline and skips retry afterwards", async () => {
      vi.useFakeTimers()
      const gate = deferred<never>()
      const embed = vi.fn(async () => gate.promise)
      const adapter = buildEmbedAdapter(embed)
      const sleep: (ms: number) => Promise<void> = vi.fn(async () => {})
      const { service } = buildService(adapter, buildRepository(), {
        sleep,
        random: () => 0.5,
      })

      let settled = false
      const promise = service
        .embedTexts({
          texts: ["texto"],
          config: withRetry({ enabled: true, maxAttempts: 5 }),
        })
        .finally(() => {
          settled = true
        })
      await flushMicrotasks()
      expect(embed).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(3000)
      expect(settled).toBe(false)

      gate.reject(
        await makeEmbeddingError("transient", "rate limited", 429),
      )
      await expect(promise).resolves.toBeNull()
      expect(embed).toHaveBeenCalledTimes(1)
      expect(sleep).not.toHaveBeenCalled()
    })

    it("logs retry failures and success without leaking memory text, vectors or keys", async () => {
      const sentinel = "S146_SECRET_MEMORY_TEXT"
      const logger = buildLogger()
      let calls = 0
      const adapter = buildEmbedAdapter(async (input) => {
        calls += 1
        if (calls === 1) {
          throw await makeEmbeddingError(
            "transient",
            `provider error ${sentinel}`,
            503,
          )
        }
        return fakeEmbed(input)
      })
      const { service } = buildService(adapter, buildRepository(), {
        logger,
        sleep: vi.fn(async () => {}),
        random: () => 0.5,
      })

      const result = await service.embedTexts(
        {
          texts: [`${sentinel} dragon`],
          config: withRetry({ enabled: true, maxAttempts: 3 }),
        },
        { profile: "reindex" },
      )

      expect(result).not.toBeNull()
      expect(calls).toBe(2)

      const allCalls = [
        ...logger.debug.mock.calls,
        ...logger.info.mock.calls,
        ...logger.warn.mock.calls,
        ...logger.error.mock.calls,
      ]
      const serialized = JSON.stringify(allCalls, (_key, value) =>
        value instanceof Error
          ? `${value.name}:${value.message}:${value.stack ?? ""}`
          : value,
      )
      expect(serialized).not.toContain(sentinel)

      const contexts = [
        ...logger.debug.mock.calls,
        ...logger.info.mock.calls,
        ...logger.warn.mock.calls,
      ]
        .map((call) => call[1])
        .filter(
          (context): context is Record<string, unknown> =>
            typeof context === "object" && context !== null,
        )
      expect(
        contexts.some(
          (context) =>
            context.provider === config.provider &&
            context.model === config.model &&
            context.attempt !== undefined,
        ),
      ).toBe(true)
      expect(
        contexts.some(
          (context) =>
            context.kind === "transient" &&
            context.httpStatus === 503 &&
            context.attempt !== undefined,
        ),
      ).toBe(true)
    })
  })
})
