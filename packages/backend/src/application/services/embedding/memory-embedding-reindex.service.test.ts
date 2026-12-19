import { describe, expect, it, vi } from "vitest"

import type {
  EmbeddingReindexStateDTO,
  ReindexEmbeddingsResultDTO,
} from "@workspace/shared/types/embedding"

import type { Logger } from "../../../domain/ports/logger.port"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import type { ReindexMemoryEmbeddingsUseCase } from "../../use-cases/memory/reindex-memory-embeddings.use-case"
import type { EmbeddingRuntimeConfig } from "./embedding-config"
import { DETERMINISTIC_EMBEDDING_MODEL } from "../../../test-utils/deterministic-embedding"
import { MemoryEmbeddingReindexService } from "./memory-embedding-reindex.service"

const REINDEX_STATE_KEY = "embeddings_reindex_state"
const SENTINEL = "S142_SECRET_MEMORY_TEXT"

const activeConfig: EmbeddingRuntimeConfig = {
  provider: "ollama",
  providerInstanceId: null,
  model: DETERMINISTIC_EMBEDDING_MODEL,
  dimension: 8,
}

const activeTarget = {
  provider: "ollama" as const,
  providerInstanceId: null,
  model: DETERMINISTIC_EMBEDDING_MODEL,
}

const idleState: EmbeddingReindexStateDTO = {
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
}

const pendingState: EmbeddingReindexStateDTO = {
  ...idleState,
  status: "pending",
  target: activeTarget,
}

const result = (overrides: Partial<ReindexEmbeddingsResultDTO> = {}) => ({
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
      embeddings_model_ollama: DETERMINISTIC_EMBEDDING_MODEL,
      embeddings_model_openai_compatible: "",
      embeddings_dimension: "8",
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
  const readState = (): EmbeddingReindexStateDTO | null => {
    const raw = values.get(REINDEX_STATE_KEY)
    return raw ? (JSON.parse(raw) as EmbeddingReindexStateDTO) : null
  }
  const stateWrites = (): EmbeddingReindexStateDTO[] => {
    const writes: string[] = []
    for (const [key, value] of vi.mocked(settings.set).mock.calls) {
      if (key === REINDEX_STATE_KEY) writes.push(value)
    }
    for (const [entries] of vi.mocked(settings.setMany).mock.calls) {
      const value = entries[REINDEX_STATE_KEY]
      if (value !== undefined) writes.push(value)
    }
    return writes.map(
      (value) => JSON.parse(value) as EmbeddingReindexStateDTO,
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

const buildService = (params: {
  execute?: ReturnType<typeof vi.fn>
  initial?: Record<string, string | null>
  config?: EmbeddingRuntimeConfig | null
  resolveConfig?: () => Promise<EmbeddingRuntimeConfig | null>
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
  const service = new MemoryEmbeddingReindexService({
    reindex: {
      execute:
        execute as unknown as ReindexMemoryEmbeddingsUseCase["execute"],
    },
    settings,
    logger,
    resolveConfig,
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
// event loop check phase, so a deferred setImmediate start must still be
// pending after this returns.
const drainMicrotasks = async (turns = 20): Promise<void> => {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve()
  }
}

const flushCheckPhase = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve)
  })

describe("MemoryEmbeddingReindexService", () => {
  it("resolves whenIdle immediately when no run is scheduled", async () => {
    const { service } = buildService()

    await expect(service.whenIdle()).resolves.toBeUndefined()
  })

  it("defers the run start until after the microtask drain", async () => {
    const execute = vi.fn(async () => result())
    const { service } = buildService({ execute })

    service.schedule()
    await drainMicrotasks()

    expect(execute).not.toHaveBeenCalled()

    await flushCheckPhase()
    await service.whenIdle()

    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("assigns activeRun in the same tick and shares the deferred run", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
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
    const { service } = buildService({ execute })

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
    expect(idleResolved).toBe(false)

    first.resolve(result())
    await expect(manual).resolves.toEqual(result())
    await idle

    expect(execute).toHaveBeenCalledTimes(1)
    expect(maxActive).toBe(1)
  })

  it("collapses a coalesced schedule during the defer into a single run", async () => {
    const execute = vi
      .fn()
      .mockImplementationOnce(async () => result({ indexed: 4, missing: 2 }))
      .mockImplementationOnce(async () =>
        result({ indexed: 0, missing: 0, failed: 0 }),
      )
    const { service, readState } = buildService({ execute })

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

  it("collapses two schedule calls during the defer into a single flight", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    let active = 0
    let maxActive = 0
    const execute = vi
      .fn()
      .mockImplementationOnce(async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        started.signal()
        try {
          return await first.promise
        } finally {
          active -= 1
        }
      })
    const { service } = buildService({ execute })

    service.schedule()
    service.schedule()
    await started.promise
    first.resolve(result())
    await service.whenIdle()

    expect(execute).toHaveBeenCalledTimes(1)
    expect(maxActive).toBe(1)
  })

  it("persists pending, running and completed states", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    const execute = vi.fn(async () => {
      started.signal()
      return await first.promise
    })
    const { service, readState } = buildService({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: JSON.stringify(pendingState),
      },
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

  it("runNow starts a run when idle", async () => {
    const execute = vi.fn(async () => result({ indexed: 7 }))
    const { service, readState } = buildService({ execute })

    const value = await service.runNow()

    expect(value).toEqual(result({ indexed: 7 }))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(readState()).toMatchObject({ status: "completed", indexed: 7 })
  })

  it("runNow preserves the manual result when embeddings are disabled", async () => {
    const execute = vi.fn(async () =>
      result({ indexed: 0, missing: 6, failed: 0 }),
    )
    const { service, readState } = buildService({ execute, config: null })

    const value = await service.runNow()

    expect(value).toEqual(result({ indexed: 0, missing: 6, failed: 0 }))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(readState()).toEqual(idleState)
  })

  it("propagates a manual reindex error when embeddings are disabled", async () => {
    const execute = vi.fn(async () => {
      throw new Error("manual reindex failed")
    })
    const { service, readState } = buildService({ execute, config: null })

    await expect(service.runNow()).rejects.toThrow("manual reindex failed")
    expect(execute).toHaveBeenCalledTimes(1)
    expect(readState()).toEqual(idleState)

    const scheduledExecute = vi.fn(async () => {
      throw new Error("scheduled reindex failed")
    })
    const scheduled = buildService({
      execute: scheduledExecute,
      config: null,
    })
    scheduled.service.schedule()
    await expect(scheduled.service.whenIdle()).resolves.toBeUndefined()
    expect(scheduledExecute).not.toHaveBeenCalled()
    expect(scheduled.readState()).toEqual(idleState)
  })

  it("releases activeRun after a successful run so runNow starts fresh", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce(result({ indexed: 1 }))
      .mockResolvedValueOnce(result({ indexed: 2 }))
    const { service } = buildService({ execute })

    const firstValue = await service.runNow()
    await service.whenIdle()
    const secondValue = await service.runNow()

    expect(firstValue).toEqual(result({ indexed: 1 }))
    expect(secondValue).toEqual(result({ indexed: 2 }))
    expect(secondValue).not.toEqual(firstValue)
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it("releases activeRun after a throw so whenIdle resolves and runNow starts fresh", async () => {
    const execute = vi.fn(async () => result({ indexed: 4 }))
    let attempt = 0
    const resolveConfig = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) throw new Error("config exploded")
      return activeConfig
    })
    const { service, readState } = buildService({ execute, resolveConfig })

    service.schedule()
    await expect(service.whenIdle()).resolves.toBeUndefined()
    expect(execute).not.toHaveBeenCalled()

    await expect(service.runNow()).resolves.toEqual(result({ indexed: 4 }))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(readState()).toMatchObject({ status: "completed", indexed: 4 })
  })

  it("cancels an in-flight run and leaves the state idle", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    let options: { shouldStop?: () => boolean } | undefined
    const execute = vi.fn(
      async (received?: { shouldStop?: () => boolean }) => {
        options = received
        started.signal()
        return await first.promise
      },
    )
    const { service, readState } = buildService({ execute })

    service.schedule()
    await started.promise
    service.cancel()

    expect(options?.shouldStop?.()).toBe(true)

    first.resolve(result({ indexed: 4, missing: 2, failed: 0 }))
    await service.whenIdle()

    expect(readState()).toEqual(idleState)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("shares the result between two concurrent runNow calls", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    const execute = vi.fn(async () => {
      started.signal()
      return await first.promise
    })
    const { service } = buildService({ execute })

    const a = service.runNow()
    const b = service.runNow()
    await started.promise
    first.resolve(result({ indexed: 5 }))

    await expect(a).resolves.toEqual(result({ indexed: 5 }))
    await expect(b).resolves.toEqual(result({ indexed: 5 }))
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("runNow waits for an active run and for its pending rerun", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    const execute = vi
      .fn()
      .mockImplementationOnce(async () => {
        started.signal()
        return await first.promise
      })
      .mockImplementationOnce(async () => result({ indexed: 9 }))
    const { service } = buildService({ execute })

    service.schedule()
    await started.promise
    const pending = service.runNow()
    service.schedule()
    first.resolve(result({ indexed: 1 }))

    await expect(pending).resolves.toEqual(result({ indexed: 9 }))
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it("resumeOnStartup only schedules and returns before the run finishes", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    const execute = vi.fn(async () => {
      started.signal()
      return await first.promise
    })
    const { service } = buildService({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: JSON.stringify(pendingState),
      },
    })

    await expect(
      Promise.race([
        service.resumeOnStartup(),
        Promise.resolve("returned" as const),
      ]),
    ).resolves.toBe("returned")
    await started.promise
    first.resolve(result())
    await service.whenIdle()
  })

  it("resumeOnStartup marks a persisted running state as interrupted", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    const execute = vi.fn(async () => {
      started.signal()
      return await first.promise
    })
    const { service, readState } = buildService({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: JSON.stringify({
          ...pendingState,
          status: "running",
        }),
      },
    })

    await service.resumeOnStartup()
    await started.promise

    expect(readState()).toMatchObject({
      status: "running",
      target: activeTarget,
      errorCode: "interrupted",
    })

    first.resolve(result({ indexed: 2 }))
    await service.whenIdle()

    expect(readState()).toMatchObject({
      status: "completed",
      indexed: 2,
      errorCode: null,
    })
  })

  it("resumeOnStartup resumes a persisted pending state without an error code", async () => {
    const first = deferred<ReindexEmbeddingsResultDTO>()
    const started = startedSignal()
    const execute = vi.fn(async () => {
      started.signal()
      return await first.promise
    })
    const { service, readState } = buildService({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: JSON.stringify(pendingState),
      },
    })

    await service.resumeOnStartup()
    await started.promise

    expect(readState()).toMatchObject({
      status: "running",
      target: activeTarget,
      errorCode: null,
    })

    first.resolve(result({ indexed: 2 }))
    await service.whenIdle()

    expect(readState()).toMatchObject({
      status: "completed",
      indexed: 2,
      errorCode: null,
    })
  })

  it.each(["idle", "completed"] as const)(
    "resumeOnStartup does not scan when the persisted state is %s",
    async (status) => {
      const execute = vi.fn(async () => result())
      const { service } = buildService({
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

  it("resumes with the active target when the persisted target differs", async () => {
    const started = startedSignal()
    const execute = vi.fn(async () => {
      started.signal()
      return result()
    })
    const { service, readState } = buildService({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: JSON.stringify({
          ...pendingState,
          target: {
            provider: "openai-compatible",
            providerInstanceId: "inst-old",
            model: "text-embedding-3-small",
          },
        }),
      },
    })

    await service.resumeOnStartup()
    await started.promise
    await service.whenIdle()

    expect(readState()).toMatchObject({
      status: "completed",
      target: activeTarget,
    })
  })

  it("goes idle and does not run when embeddings are disabled", async () => {
    const execute = vi.fn(async () => result())
    const { service, readState } = buildService({
      execute,
      config: null,
      initial: {
        embeddings_provider: "",
        [REINDEX_STATE_KEY]: JSON.stringify(pendingState),
      },
    })

    await service.resumeOnStartup()
    await service.whenIdle()

    expect(execute).not.toHaveBeenCalled()
    expect(readState()).toEqual(idleState)
  })

  it("goes idle and warns without dumping a corrupt persisted state", async () => {
    const execute = vi.fn(async () => result())
    const { service, readState, logger } = buildService({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: `{"status":"running","memoryText":"${SENTINEL}`,
      },
    })

    await service.resumeOnStartup()
    await service.whenIdle()

    expect(execute).not.toHaveBeenCalled()
    expect(readState()).toEqual(idleState)
    expect(logger.warn).toHaveBeenCalled()
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(SENTINEL)
  })

  it("persists progress and the final missing count", async () => {
    const execute = vi.fn(async (options?: {
      onProgress?: (progress: { indexed: number; failed: number }) => void
    }) => {
      options?.onProgress?.({ indexed: 16, failed: 0 })
      options?.onProgress?.({ indexed: 32, failed: 1 })
      return result({ indexed: 32, missing: 2, failed: 1 })
    })
    const { service, readState, stateWrites } = buildService({ execute })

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
  })

  it("completes with a provider-unavailable code when every memory fails", async () => {
    const execute = vi.fn(async () =>
      result({ indexed: 0, missing: 6, failed: 6 }),
    )
    const { service, readState } = buildService({ execute })

    service.schedule()
    await service.whenIdle()

    expect(readState()).toMatchObject({
      status: "completed",
      indexed: 0,
      failed: 6,
      missing: 6,
      errorCode: "provider-unavailable",
    })
  })

  it("completes without an error code when only some memories fail", async () => {
    const execute = vi.fn(async () =>
      result({ indexed: 5, missing: 1, failed: 2 }),
    )
    const { service, readState } = buildService({ execute })

    service.schedule()
    await service.whenIdle()

    expect(readState()).toMatchObject({
      status: "completed",
      indexed: 5,
      failed: 2,
      missing: 1,
      errorCode: null,
    })
  })

  it("marks the state failed with an unknown code when the run throws", async () => {
    const execute = vi.fn(async () => {
      throw new Error(`${SENTINEL} exploded`)
    })
    const { service, readState, logger } = buildService({ execute })

    service.schedule()
    await service.whenIdle()

    expect(readState()).toMatchObject({
      status: "failed",
      finishedAt: expect.any(String),
      errorCode: "unknown",
    })
    expect(JSON.stringify(readState())).not.toContain(SENTINEL)
    expect(logger.error).toHaveBeenCalled()
    // The raw error must not reach the logger: pino would serialize its
    // message and stack, which may echo memory text.
    expect(logger.error.mock.calls[0]?.[1]).toBeUndefined()
    const errorContexts = logger.error.mock.calls
      .map((call) => call[2] as Record<string, unknown> | undefined)
      .filter((context): context is Record<string, unknown> => Boolean(context))
    expect(
      errorContexts.some(
        (context) =>
          context.provider === activeConfig.provider &&
          context.model === activeConfig.model &&
          context.errorClass === "Error",
      ),
    ).toBe(true)
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(SENTINEL)
  })

  it("logs start and completion with provider, model, counts and duration", async () => {
    const extra = {
      ...result({ indexed: 3, missing: 1, failed: 1 }),
      memoryText: SENTINEL,
      vector: [SENTINEL],
      apiKey: SENTINEL,
    }
    const execute = vi.fn(
      async () => extra as unknown as ReindexEmbeddingsResultDTO,
    )
    const { service, readState, logger } = buildService({ execute })

    service.schedule()
    await service.whenIdle()

    const contexts = logger.info.mock.calls
      .map((call) => call[1] as Record<string, unknown> | undefined)
      .filter((context): context is Record<string, unknown> => Boolean(context))
    expect(
      contexts.some(
        (context) =>
          context.provider === activeConfig.provider &&
          context.model === activeConfig.model,
      ),
    ).toBe(true)
    expect(
      contexts.some(
        (context) =>
          context.indexed === 3 &&
          context.failed === 1 &&
          context.missing === 1 &&
          typeof context.durationMs === "number",
      ),
    ).toBe(true)
    expect(JSON.stringify(readState())).not.toContain(SENTINEL)
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(SENTINEL)
  })

  it("persists limitReached on completed runs and returns the flag from runNow", async () => {
    const execute = vi.fn(async () =>
      result({ indexed: 200, missing: 300, failed: 0, limitReached: true }),
    )
    const { service, readState } = buildService({ execute })

    const value = await service.runNow()

    expect(value).toEqual(
      result({ indexed: 200, missing: 300, failed: 0, limitReached: true }),
    )
    expect(value.limitReached).toBe(true)
    expect(readState()).toMatchObject({
      status: "completed",
      indexed: 200,
      missing: 300,
      errorCode: null,
      limitReached: true,
    })
  })

  it("does not relaunch a completed run that reached the remote limit on startup", async () => {
    const execute = vi.fn(async () => result())
    const completedLimited: EmbeddingReindexStateDTO = {
      ...idleState,
      status: "completed",
      target: activeTarget,
      startedAt: "2026-12-06T10:00:00.000Z",
      finishedAt: "2026-12-06T10:00:05.000Z",
      indexed: 200,
      failed: 0,
      missing: 300,
      errorCode: null,
      limitReached: true,
    }
    const { service, readState } = buildService({
      execute,
      initial: {
        [REINDEX_STATE_KEY]: JSON.stringify(completedLimited),
      },
    })

    await service.resumeOnStartup()
    await service.whenIdle()

    expect(execute).not.toHaveBeenCalled()
    expect(readState()).toMatchObject({
      status: "completed",
      missing: 300,
      limitReached: true,
    })
  })
})
