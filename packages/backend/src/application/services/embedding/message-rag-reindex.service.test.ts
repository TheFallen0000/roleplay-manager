import { describe, expect, it, vi } from "vitest"

import type {
  MessageRagReindexStateDTO,
  ReindexMessageRagResultDTO,
} from "@workspace/shared/types/embedding"

import { Message } from "../../../domain/entities/message.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { Logger } from "../../../domain/ports/logger.port"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingRepository,
  MessageEmbeddingWrite,
} from "../../../domain/ports/message-embedding.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import type { EmbeddingRuntimeConfig } from "./embedding-config"
import { MessageRagReindexService } from "./message-rag-reindex.service"
import { ReindexMessageRagUseCase } from "../../use-cases/memory/reindex-message-rag.use-case"

const REINDEX_STATE_KEY = "message_rag_reindex_state"
const SENTINEL = "S148_SECRET_MESSAGE_TEXT"
const now = new Date("2026-12-20T12:00:00.000Z")

const activeConfig: EmbeddingRuntimeConfig = {
  provider: "ollama",
  providerInstanceId: null,
  model: "deterministic-embed",
  dimension: 8,
}

const activeTarget = {
  provider: "ollama" as const,
  providerInstanceId: null,
  model: "deterministic-embed",
}

const idleState: MessageRagReindexStateDTO = {
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
}

const pendingState: MessageRagReindexStateDTO = {
  ...idleState,
  status: "pending",
  target: activeTarget,
}

const result = (
  overrides: Partial<ReindexMessageRagResultDTO> = {},
): ReindexMessageRagResultDTO => ({
  indexed: 2,
  missing: 0,
  failed: 0,
  ...overrides,
})

const buildSettings = (initial: Record<string, string | null> = {}) => {
  const values = new Map<string, string | null>(
    Object.entries({
      embeddings_provider: "ollama",
      embeddings_provider_instance_id: "",
      embeddings_model_ollama: "deterministic-embed",
      embeddings_model_openai_compatible: "",
      embeddings_dimension: "8",
      embeddings_message_rag_enabled: "true",
      ...initial,
    }),
  )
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
  const readState = (): MessageRagReindexStateDTO | null => {
    const raw = values.get(REINDEX_STATE_KEY)
    return raw ? (JSON.parse(raw) as MessageRagReindexStateDTO) : null
  }
  const stateWrites = (): MessageRagReindexStateDTO[] => {
    const writes: string[] = []
    for (const [key, value] of vi.mocked(settings.set).mock.calls) {
      if (key === REINDEX_STATE_KEY) writes.push(value)
    }
    for (const [entries] of vi.mocked(settings.setMany).mock.calls) {
      const value = entries[REINDEX_STATE_KEY]
      if (value !== undefined) writes.push(value)
    }
    return writes.map(
      (value) => JSON.parse(value) as MessageRagReindexStateDTO,
    )
  }
  return { settings, values, readState, stateWrites }
}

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

const buildScheduler = (params: {
  execute?: ReturnType<typeof vi.fn>
  initial?: Record<string, string | null>
  config?: EmbeddingRuntimeConfig | null
  resolveConfig?: () => Promise<EmbeddingRuntimeConfig | null>
  resolveEnabled?: () => Promise<boolean>
} = {}) => {
  const execute = params.execute ?? vi.fn(async () => result())
  const { settings, values, readState, stateWrites } = buildSettings(
    params.initial,
  )
  const logger = buildLogger()
  const resolveConfig =
    params.resolveConfig ??
    vi.fn(async () =>
      "config" in params ? params.config ?? null : activeConfig,
    )
  const service = new MessageRagReindexService({
    reindex: {
      execute:
        execute as unknown as ReindexMessageRagUseCase["execute"],
    },
    settings,
    logger,
    resolveConfig,
    ...(params.resolveEnabled ? { resolveEnabled: params.resolveEnabled } : {}),
  })
  return {
    service,
    execute,
    settings,
    values,
    readState,
    stateWrites,
    logger,
    resolveConfig,
  }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolver) => {
    resolve = resolver
  })
  return { promise, resolve }
}

const startedSignal = () => {
  const started = deferred<void>()
  return {
    promise: started.promise,
    signal: () => started.resolve(undefined),
  }
}

// Drains only queued microtasks. Awaiting resolved promises never enters the
// event loop check phase, so a deferred setImmediate start must still be pending.
const drainMicrotasks = async (turns = 20): Promise<void> => {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve()
  }
}

const flushCheckPhase = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve)
  })

describe("MessageRagReindexService", () => {
  it("resolves whenIdle immediately when no run is scheduled", async () => {
    const { service } = buildScheduler()

    await expect(service.whenIdle()).resolves.toBeUndefined()
  })

  it("defers the run start to setImmediate so pending stays visible", async () => {
    const execute = vi.fn(async () => result())
    const { service, readState } = buildScheduler({
      execute,
      initial: { [REINDEX_STATE_KEY]: JSON.stringify(pendingState) },
    })

    service.schedule()
    await drainMicrotasks()
    expect(execute).not.toHaveBeenCalled()
    expect(readState()).toMatchObject({ status: "pending" })

    await flushCheckPhase()
    await service.whenIdle()
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("shares the deferred run between schedule and runNow (single-flight)", async () => {
    const first = deferred<ReindexMessageRagResultDTO>()
    const started = startedSignal()
    let active = 0
    let maxActive = 0
    let firstShouldStop: boolean | undefined
    const execute = vi
      .fn()
      .mockImplementationOnce(async (options?: { shouldStop?: () => boolean }) => {
        firstShouldStop = options?.shouldStop?.()
        active += 1
        maxActive = Math.max(maxActive, active)
        started.signal()
        try {
          return await first.promise
        } finally {
          active -= 1
        }
      })
    const { service } = buildScheduler({ execute })

    service.schedule()
    service.schedule()
    let idleResolved = false
    const idle = service.whenIdle().then(() => {
      idleResolved = true
    })
    const manual = service.runNow()

    await drainMicrotasks()
    expect(execute).not.toHaveBeenCalled()
    expect(idleResolved).toBe(false)

    await flushCheckPhase()
    await started.promise
    expect(execute).toHaveBeenCalledTimes(1)
    expect(firstShouldStop).toBe(false)

    first.resolve(result())
    await expect(manual).resolves.toEqual(result())
    await idle
    expect(maxActive).toBe(1)
  })

  it("collapses coalesced schedule calls during the defer into a single run", async () => {
    const execute = vi.fn(async () => result({ indexed: 4, missing: 2 }))
    const { service, readState } = buildScheduler({ execute })

    service.schedule()
    service.schedule()
    await drainMicrotasks()
    expect(execute).not.toHaveBeenCalled()

    await flushCheckPhase()
    await service.whenIdle()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(readState()).toMatchObject({
      status: "completed",
      indexed: 4,
      missing: 2,
    })
  })

  it("persists running and completed states around the run", async () => {
    const first = deferred<ReindexMessageRagResultDTO>()
    const started = startedSignal()
    const execute = vi.fn(async () => {
      started.signal()
      return await first.promise
    })
    const { service, readState } = buildScheduler({
      execute,
      initial: { [REINDEX_STATE_KEY]: JSON.stringify(pendingState) },
    })

    service.schedule()
    await started.promise
    expect(readState()).toMatchObject({
      status: "running",
      target: activeTarget,
      startedAt: expect.any(String),
      finishedAt: null,
      indexed: 0,
      failed: 0,
      missing: null,
      errorCode: null,
    })

    first.resolve(result({ indexed: 4, missing: 2, failed: 1 }))
    await service.whenIdle()
    expect(readState()).toMatchObject({
      status: "completed",
      target: activeTarget,
      startedAt: expect.any(String),
      finishedAt: expect.any(String),
      indexed: 4,
      failed: 1,
      missing: 2,
      errorCode: null,
    })
  })

  it("runNow starts when idle, preserves manual disabled results and propagates manual disabled errors", async () => {
    const execute = vi.fn(async () => result({ indexed: 7 }))
    const { service, readState } = buildScheduler({ execute })
    await expect(service.runNow()).resolves.toEqual(result({ indexed: 7 }))
    expect(readState()).toMatchObject({ status: "completed", indexed: 7 })

    const disabledExecute = vi.fn(async () =>
      result({ indexed: 0, missing: 6, failed: 0 }),
    )
    const disabled = buildScheduler({ execute: disabledExecute, config: null })
    await expect(disabled.service.runNow()).resolves.toEqual(
      result({ indexed: 0, missing: 6, failed: 0 }),
    )
    expect(disabledExecute).toHaveBeenCalledTimes(1)
    expect(disabled.readState()).toEqual(idleState)

    const throwing = buildScheduler({
      execute: vi.fn(async () => {
        throw new Error("manual reindex failed")
      }),
      config: null,
    })
    await expect(throwing.service.runNow()).rejects.toThrow(
      "manual reindex failed",
    )
    expect(throwing.readState()).toEqual(idleState)
  })

  it.each(["success", "throw"] as const)(
    "finally clears activeRun after a %s so whenIdle resolves and runNow starts fresh",
    async (mode) => {
      let attempt = 0
      const execute = vi.fn(async () => {
        attempt += 1
        if (mode === "throw" && attempt === 1) throw new Error("boom")
        return result({ indexed: attempt })
      })
      const { service } = buildScheduler({ execute })

      if (mode === "throw") {
        service.schedule()
        await expect(service.whenIdle()).resolves.toBeUndefined()
        await expect(service.runNow()).resolves.toEqual(result({ indexed: 2 }))
      } else {
        await expect(service.runNow()).resolves.toEqual(result({ indexed: 1 }))
        await service.whenIdle()
        await expect(service.runNow()).resolves.toEqual(result({ indexed: 2 }))
      }
      expect(execute).toHaveBeenCalledTimes(2)
    },
  )

  it("cancels an in-flight run between batches and leaves the state idle", async () => {
    const first = deferred<ReindexMessageRagResultDTO>()
    const started = startedSignal()
    let options: { shouldStop?: () => boolean } | undefined
    const execute = vi.fn(async (received?: { shouldStop?: () => boolean }) => {
      options = received
      started.signal()
      return await first.promise
    })
    const { service, readState } = buildScheduler({ execute })

    service.schedule()
    await started.promise
    service.cancel()
    expect(options?.shouldStop?.()).toBe(true)

    first.resolve(result({ indexed: 4, missing: 2, failed: 0 }))
    await service.whenIdle()
    expect(readState()).toEqual(idleState)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("runNow shares an active run and waits for its pending rerun", async () => {
    const first = deferred<ReindexMessageRagResultDTO>()
    const started = startedSignal()
    const execute = vi
      .fn()
      .mockImplementationOnce(async () => {
        started.signal()
        return await first.promise
      })
      .mockImplementationOnce(async () => result({ indexed: 9 }))
    const { service } = buildScheduler({ execute })

    service.schedule()
    await started.promise
    const pending = service.runNow()
    service.schedule()
    first.resolve(result({ indexed: 1 }))

    await expect(pending).resolves.toEqual(result({ indexed: 9 }))
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it("resumeOnStartup only schedules pending and running states and marks running interrupted", async () => {
    const startedPending = startedSignal()
    const pendingExecute = vi.fn(async () => {
      startedPending.signal()
      return result({ indexed: 2 })
    })
    const pendingService = buildScheduler({
      execute: pendingExecute,
      initial: { [REINDEX_STATE_KEY]: JSON.stringify(pendingState) },
    })

    await pendingService.service.resumeOnStartup()
    await startedPending.promise
    expect(pendingService.readState()).toMatchObject({
      status: "running",
      target: activeTarget,
      errorCode: null,
    })
    await pendingService.service.whenIdle()
    expect(pendingService.readState()).toMatchObject({
      status: "completed",
      indexed: 2,
      errorCode: null,
    })

    const runningStarted = startedSignal()
    const runningExecute = vi.fn(async () => {
      runningStarted.signal()
      return result({ indexed: 2 })
    })
    const running = buildScheduler({
      execute: runningExecute,
      initial: {
        [REINDEX_STATE_KEY]: JSON.stringify({
          ...pendingState,
          status: "running",
        }),
      },
    })
    await running.service.resumeOnStartup()
    await runningStarted.promise
    expect(running.readState()).toMatchObject({
      status: "running",
      target: activeTarget,
      errorCode: "interrupted",
    })
    await running.service.whenIdle()
    expect(running.readState()).toMatchObject({
      status: "completed",
      indexed: 2,
      errorCode: null,
    })
  })

  it.each(["idle", "completed"] as const)(
    "resumeOnStartup ignores persisted %s state",
    async (status) => {
      const execute = vi.fn(async () => result())
      const { service } = buildScheduler({
        execute,
        initial: {
          [REINDEX_STATE_KEY]: JSON.stringify({ ...idleState, status }),
        },
      })

      await service.resumeOnStartup()
      await service.whenIdle()
      expect(execute).not.toHaveBeenCalled()
    },
  )

  it("resumeOnStartup goes idle when RAG has no active config and warns on corrupt state", async () => {
    const execute = vi.fn(async () => result())
    const disabled = buildScheduler({
      execute,
      config: null,
      initial: { [REINDEX_STATE_KEY]: JSON.stringify(pendingState) },
    })
    await disabled.service.resumeOnStartup()
    await disabled.service.whenIdle()
    expect(execute).not.toHaveBeenCalled()
    expect(disabled.readState()).toEqual(idleState)

    const corrupt = buildScheduler({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: `{"status":"running","messageText":"${SENTINEL}`,
      },
    })
    await corrupt.service.resumeOnStartup()
    await corrupt.service.whenIdle()
    expect(execute).not.toHaveBeenCalled()
    expect(corrupt.readState()).toEqual(idleState)
    expect(corrupt.logger.warn).toHaveBeenCalled()
    expect(JSON.stringify(corrupt.logger.warn.mock.calls)).not.toContain(SENTINEL)
  })

  it("does not resume or run the reindex when message RAG is disabled", async () => {
    const execute = vi.fn(async () => result())
    const disabled = buildScheduler({
      execute,
      resolveEnabled: vi.fn(async () => false),
      initial: { [REINDEX_STATE_KEY]: JSON.stringify(pendingState) },
    })

    await disabled.service.resumeOnStartup()
    await disabled.service.whenIdle()
    expect(execute).not.toHaveBeenCalled()
    expect(disabled.readState()).toEqual(idleState)

    await expect(disabled.service.runNow()).resolves.toEqual({
      indexed: 0,
      missing: 0,
      failed: 0,
    })
    expect(execute).not.toHaveBeenCalled()
    expect(disabled.readState()).toEqual(idleState)
  })

  it("persists progress, provider-unavailable, unknown failure and limitReached", async () => {
    const execute = vi.fn(
      async (options?: {
        onProgress?: (progress: { indexed: number; failed: number }) => void
      }) => {
        options?.onProgress?.({ indexed: 16, failed: 0 })
        options?.onProgress?.({ indexed: 32, failed: 1 })
        return result({ indexed: 32, missing: 2, failed: 1 })
      },
    )
    const { service, readState, stateWrites } = buildScheduler({ execute })
    service.schedule()
    await service.whenIdle()
    expect(readState()).toMatchObject({
      status: "completed",
      indexed: 32,
      failed: 1,
      missing: 2,
    })
    expect(stateWrites()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "running", indexed: 0 }),
        expect.objectContaining({ status: "running", indexed: 16 }),
        expect.objectContaining({ status: "running", indexed: 32, failed: 1 }),
        expect.objectContaining({
          status: "completed",
          indexed: 32,
          failed: 1,
          missing: 2,
        }),
      ]),
    )

    const failedAll = buildScheduler({
      execute: vi.fn(async () =>
        result({ indexed: 0, missing: 6, failed: 6 }),
      ),
    })
    failedAll.service.schedule()
    await failedAll.service.whenIdle()
    expect(failedAll.readState()).toMatchObject({
      status: "completed",
      errorCode: "provider-unavailable",
    })

    const limited = buildScheduler({
      execute: vi.fn(async () =>
        result({ indexed: 200, missing: 300, failed: 0, limitReached: true }),
      ),
    })
    await expect(limited.service.runNow()).resolves.toEqual(
      result({ indexed: 200, missing: 300, failed: 0, limitReached: true }),
    )
    expect(limited.readState()).toMatchObject({
      status: "completed",
      limitReached: true,
    })
    expect(Object.keys(limited.readState() ?? {})).toContain("limitReached")
  })

  it("marks a thrown run failed with unknown and never logs the raw error or message text", async () => {
    const execute = vi.fn(async () => {
      throw new Error(`${SENTINEL} exploded`)
    })
    const { service, readState, logger } = buildScheduler({ execute })
    service.schedule()
    await service.whenIdle()

    expect(readState()).toMatchObject({
      status: "failed",
      finishedAt: expect.any(String),
      errorCode: "unknown",
    })
    expect(JSON.stringify(readState())).not.toContain(SENTINEL)
    expect(logger.error).toHaveBeenCalled()
    expect(logger.error.mock.calls[0]?.[1]).toBeUndefined()
    const contexts = logger.error.mock.calls
      .map((call) => call[2] as Record<string, unknown> | undefined)
      .filter((context): context is Record<string, unknown> => Boolean(context))
    expect(
      contexts.some(
        (context) =>
          context.provider === activeConfig.provider &&
          context.model === activeConfig.model &&
          context.errorClass === "Error",
      ),
    ).toBe(true)
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(SENTINEL)
  })
})

const buildMessage = (
  conversationId: string,
  index: number,
  content = `Mensaje histórico ${index} con contenido suficiente para el índice.`,
): Message =>
  Message.create({
    id: `${conversationId}-msg-${String(index).padStart(3, "0")}`,
    conversationId,
    role: index % 2 === 0 ? "user" : "assistant",
    content,
    position: index,
    alternatives: [],
    alternativesCursor: 0,
    createdAt: now,
    editedAt: null,
  })

const buildReindexUseCase = (params: {
  conversations: Record<string, Message[]>
  locality?: "local" | "remote" | null
  remoteLimit?: number
  embedBehavior?: (message: Message) => "indexed" | "resolved" | "failed"
}) => {
  const byConversation = new Map(
    Object.entries(params.conversations).map(([id, messages]) => [id, messages]),
  )
  const allMessages = new Map(
    Object.values(params.conversations)
      .flat()
      .map((message) => [message.id, message]),
  )
  const rows = new Map<string, MessageEmbeddingRecord[]>()
  const resolved = new Set<string>()
  const processedIds: string[] = []

  const messageEmbeddingRepository = {
    replaceForMessage: vi.fn(
      async (messageId: string, records: MessageEmbeddingWrite[]) => {
        rows.set(
          messageId,
          records.map((record) => ({
            ...record,
            createdAt: now,
            updatedAt: now,
          })),
        )
      },
    ),
    findByMessageIds: vi.fn(async (ids: string[]) =>
      ids.flatMap((id) => rows.get(id) ?? []),
    ),
    listMissingMessagesForConversation: vi.fn(
      async (conversationId: string, target: { provider: string; model: string; dimension: number | null }) => {
        const messages = byConversation.get(conversationId) ?? []
        return messages
          .filter((message) => message.rawContent.length >= 32)
          .filter((message) => {
            if (resolved.has(message.id)) return false
            if (target.dimension === null) return true
            return !(rows.get(message.id) ?? []).some(
              (row) =>
                row.provider === target.provider &&
                row.model === target.model &&
                row.dimension === target.dimension,
            )
          })
          .map((message) => message.id)
      },
    ),
    findChunksForConversation: vi.fn(async () => []),
    countStatus: vi.fn(async () => ({
      indexedMessages: 0,
      missingMessages: 0,
    })),
    countStatusGlobal: vi.fn(
      async (target: { provider: string; model: string; dimension: number | null }) => {
        let indexedMessages = 0
        let totalInScope = 0
        for (const message of allMessages.values()) {
          if (message.rawContent.length < 32) continue
          totalInScope += 1
          if (resolved.has(message.id)) continue
          if (
            target.dimension !== null &&
            (rows.get(message.id) ?? []).some(
              (row) =>
                row.provider === target.provider &&
                row.model === target.model &&
                row.dimension === target.dimension,
            )
          ) {
            indexedMessages += 1
          }
        }
        return {
          indexedMessages,
          missingMessages: totalInScope - indexedMessages - resolved.size,
        }
      },
    ),
    deleteByMessageIds: vi.fn(async () => {}),
  } as unknown as MessageEmbeddingRepository

  const messageRagService = {
    embedMessage: vi.fn(
      async (input: { message: Message; config: EmbeddingRuntimeConfig }) => {
        processedIds.push(input.message.id)
        const behavior = params.embedBehavior?.(input.message) ?? "indexed"
        if (behavior === "failed") return null
        if (behavior === "resolved") {
          resolved.add(input.message.id)
          return []
        }
        const write: MessageEmbeddingWrite = {
          messageId: input.message.id,
          chunkIndex: 0,
          conversationId: input.message.conversationId,
          startOffset: 0,
          endOffset: input.message.rawContent.length,
          provider: input.config.provider,
          model: input.config.model,
          dimension: input.config.dimension ?? 8,
          vector: Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0]),
          textHash: "hash",
        }
        rows.set(input.message.id, [
          { ...write, createdAt: now, updatedAt: now },
        ])
        return [write]
      },
    ),
  }

  const conversationIds = Object.keys(params.conversations)
  const conversationRepository = {
    create: vi.fn(async (conversation) => conversation),
    findById: vi.fn(async () => null),
    list: vi.fn(async () =>
      conversationIds.map((id) => ({ id })),
    ),
    listByCharacterId: vi.fn(async () => []),
    listByCharacterIds: vi.fn(async () => []),
    existsByAssetId: vi.fn(async () => false),
    update: vi.fn(async (conversation) => conversation),
    updateSettings: vi.fn(async () => ({}) as never),
    clearProviderInstanceId: vi.fn(async () => {}),
  } as unknown as ConversationRepository

  const messageRepository = {
    findById: vi.fn(async (id: string) => allMessages.get(id) ?? null),
    findByIds: vi.fn(async (ids: string[]) =>
      ids
        .map((id) => allMessages.get(id))
        .filter((message): message is Message => message !== undefined),
    ),
    findByConversationId: vi.fn(async (conversationId: string) =>
      byConversation.get(conversationId) ?? [],
    ),
  } as unknown as MessageRepository

  const { settings } = buildSettings()
  const useCase = new ReindexMessageRagUseCase({
    conversationRepository,
    messageRepository,
    messageEmbeddingRepository,
    messageRagService: messageRagService as never,
    settings,
    resolveConfig: vi.fn(async () => activeConfig),
    ...(params.locality !== undefined
      ? { resolveLocality: vi.fn(async () => params.locality ?? null) }
      : {}),
    ...(params.remoteLimit !== undefined
      ? { resolveRemoteLimit: vi.fn(async () => params.remoteLimit!) }
      : {}),
  })
  return {
    useCase,
    messageRagService,
    messageEmbeddingRepository,
    messageRepository,
    processedIds,
    rows,
  }
}

describe("ReindexMessageRagUseCase limits", () => {
  it("SCH3: remote runs truncate the last batch at the message limit", async () => {
    const conversationId = "conv-1"
    const messages = Array.from({ length: 500 }, (_, index) =>
      buildMessage(conversationId, index),
    )
    const { useCase, processedIds } = buildReindexUseCase({
      conversations: { [conversationId]: messages },
      locality: "remote",
      remoteLimit: 200,
    })

    const value = await useCase.execute()

    expect(value).toEqual({
      indexed: 200,
      missing: 300,
      failed: 0,
      limitReached: true,
    })
    expect(value.indexed + value.failed).toBeLessThanOrEqual(200)
    expect(processedIds).toHaveLength(200)
  })

  it("SCH3: exact boundary does not report limitReached", async () => {
    const conversationId = "conv-1"
    const messages = Array.from({ length: 200 }, (_, index) =>
      buildMessage(conversationId, index),
    )
    const { useCase, processedIds } = buildReindexUseCase({
      conversations: { [conversationId]: messages },
      locality: "remote",
      remoteLimit: 200,
    })

    const value = await useCase.execute()

    expect(value).toEqual({
      indexed: 200,
      missing: 0,
      failed: 0,
      limitReached: false,
    })
    expect(value.indexed + value.failed).toBeLessThanOrEqual(200)
    expect(processedIds).toHaveLength(200)
  })

  it("SCH3: local targets ignore the remote limit", async () => {
    const conversationId = "conv-1"
    const messages = Array.from({ length: 40 }, (_, index) =>
      buildMessage(conversationId, index),
    )
    const { useCase, processedIds } = buildReindexUseCase({
      conversations: { [conversationId]: messages },
      locality: "local",
      remoteLimit: 5,
    })

    const value = await useCase.execute()

    expect(value.indexed).toBe(40)
    expect(value.failed).toBe(0)
    expect(value.missing).toBe(0)
    expect(value.limitReached ?? false).toBe(false)
    expect(processedIds).toHaveLength(40)
  })

  it("SCH3: failed messages count against the remote limit", async () => {
    const conversationId = "conv-1"
    const messages = Array.from({ length: 20 }, (_, index) =>
      buildMessage(conversationId, index),
    )
    const { useCase, processedIds } = buildReindexUseCase({
      conversations: { [conversationId]: messages },
      locality: "remote",
      remoteLimit: 16,
      embedBehavior: () => "failed",
    })

    const value = await useCase.execute()

    expect(value).toEqual({
      indexed: 0,
      failed: 16,
      missing: 20,
      limitReached: true,
    })
    expect(value.indexed + value.failed).toBeLessThanOrEqual(16)
    expect(processedIds).toHaveLength(16)
  })

  it("resolves zero-chunk in-scope messages without counting them as failed", async () => {
    const conversationId = "conv-1"
    const oocOnly = buildMessage(
      conversationId,
      0,
      `// ${"x".repeat(60)} //`,
    )
    const { useCase } = buildReindexUseCase({
      conversations: { [conversationId]: [oocOnly] },
      locality: "remote",
      remoteLimit: 10,
      embedBehavior: () => "resolved",
    })

    const value = await useCase.execute()

    expect(value).toEqual({
      indexed: 0,
      missing: 0,
      failed: 0,
      limitReached: false,
    })
  })
})
