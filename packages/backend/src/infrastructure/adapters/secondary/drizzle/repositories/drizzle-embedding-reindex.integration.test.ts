import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { ReindexEmbeddingsResultDTO } from "@workspace/shared/types/embedding"

import type { EmbeddingRepository } from "../../../../../domain/ports/embedding.repository"
import type { Logger } from "../../../../../domain/ports/logger.port"
import type { ProviderInstanceRepository } from "../../../../../domain/ports/provider-instance.repository"
import { resolveEmbeddingConfig } from "../../../../../application/services/embedding/embedding-config"
import { MemoryEmbeddingReindexService } from "../../../../../application/services/embedding/memory-embedding-reindex.service"
import { ConfigureEmbeddingUseCase } from "../../../../../application/use-cases/memory/configure-embedding.use-case"
import { GetEmbeddingConfigUseCase } from "../../../../../application/use-cases/memory/get-embedding-config.use-case"
import type { ReindexMemoryEmbeddingsUseCase } from "../../../../../application/use-cases/memory/reindex-memory-embeddings.use-case"
import { DETERMINISTIC_EMBEDDING_MODEL } from "../../../../../test-utils/deterministic-embedding"
import { buildDatabase, runMigrations } from "../../../../config/database"
import { DrizzleSettingsRepository } from "./drizzle-settings.repository"

const root = mkdtempSync(join(tmpdir(), "rm-embedding-reindex-integration-"))
const db = buildDatabase(join(root, "test.db"))
const sqlite = (
  db as unknown as {
    $client: {
      prepare: (sql: string) => {
        run: () => unknown
      }
      close: () => void
    }
  }
).$client

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolver) => {
    resolve = resolver
  })
  return { promise, resolve }
}

// Drains queued microtasks without entering the event loop check phase, so a
// deferred setImmediate start must not have run yet.
const drainMicrotasks = async (turns = 20): Promise<void> => {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve()
  }
}

const createLogger = (): Logger => {
  const logger: Logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  }
  return logger
}

const providerInstanceRepository = {
  list: vi.fn(async () => []),
  findById: vi.fn(async () => null),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(async () => {}),
} as unknown as ProviderInstanceRepository

const embeddingRepository = {
  countStatusGlobal: vi.fn(async () => ({ indexed: 0, missing: 0 })),
} as unknown as EmbeddingRepository

beforeAll(() => {
  runMigrations(db)
})

beforeEach(() => {
  sqlite.prepare("DELETE FROM settings").run()
})

afterAll(() => {
  sqlite.close()
  rmSync(root, { recursive: true, force: true })
})

describe("embedding reindex integration", () => {
  it("keeps the persisted reindex pending until the check phase starts the run", async () => {
    const settings = new DrizzleSettingsRepository(db)
    const gate = deferred<ReindexEmbeddingsResultDTO>()
    const started = deferred<void>()
    const execute = vi.fn(async () => {
      started.resolve()
      return await gate.promise
    })
    const reindexService = new MemoryEmbeddingReindexService({
      reindex: {
        execute:
          execute as unknown as ReindexMemoryEmbeddingsUseCase["execute"],
      },
      settings,
      logger: createLogger(),
      resolveConfig: () => resolveEmbeddingConfig(settings),
    })
    const configure = new ConfigureEmbeddingUseCase(
      settings,
      providerInstanceRepository,
      {
        onTargetChanged: () => {
          reindexService.schedule()
        },
        onTargetCleared: () => {
          reindexService.cancel()
        },
      },
    )
    const getConfig = new GetEmbeddingConfigUseCase(
      settings,
      providerInstanceRepository,
      embeddingRepository,
    )

    await configure.execute({
      provider: "ollama",
      providerInstanceId: null,
      models: { ollama: DETERMINISTIC_EMBEDDING_MODEL },
    })
    await drainMicrotasks()

    const beforeStart = await getConfig.execute()

    expect(beforeStart.reindex.status).toBe("pending")
    expect(beforeStart.reindex.errorCode).toBeNull()
    expect(execute).not.toHaveBeenCalled()

    await new Promise<void>((resolve) => {
      setImmediate(resolve)
    })
    await started.promise

    const running = await getConfig.execute()

    expect(running.reindex).toMatchObject({
      status: "running",
      target: {
        provider: "ollama",
        providerInstanceId: null,
        model: DETERMINISTIC_EMBEDDING_MODEL,
      },
    })
    expect(execute).toHaveBeenCalledTimes(1)

    gate.resolve({ indexed: 2, missing: 0, failed: 0 })
    await reindexService.whenIdle()

    const completed = await getConfig.execute()

    expect(completed.reindex).toMatchObject({
      status: "completed",
      target: {
        provider: "ollama",
        providerInstanceId: null,
        model: DETERMINISTIC_EMBEDDING_MODEL,
      },
      indexed: 2,
      failed: 0,
      missing: 0,
      errorCode: null,
    })
  })
})
