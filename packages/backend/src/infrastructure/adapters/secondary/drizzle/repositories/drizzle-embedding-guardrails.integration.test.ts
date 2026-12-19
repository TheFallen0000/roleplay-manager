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

import type {
  ProviderInstanceRecord,
  ProviderInstanceRepository,
} from "../../../../../domain/ports/provider-instance.repository"
import { ConfigureEmbeddingUseCase } from "../../../../../application/use-cases/memory/configure-embedding.use-case"
import { GetEmbeddingConfigUseCase } from "../../../../../application/use-cases/memory/get-embedding-config.use-case"
import { buildDatabase, runMigrations } from "../../../../config/database"
import { DrizzleMemoryEmbeddingRepository } from "./drizzle-memory-embedding.repository"
import { DrizzleSettingsRepository } from "./drizzle-settings.repository"

const root = mkdtempSync(join(tmpdir(), "rm-embedding-guardrails-integration-"))
const db = buildDatabase(join(root, "test.db"))
const sqlite = (
  db as unknown as {
    $client: {
      prepare: (sql: string) => {
        run: (...params: unknown[]) => unknown
      }
      close: () => void
    }
  }
).$client
const now = "2026-12-06T10:00:00.000Z"
const unixNow = Math.floor(new Date(now).getTime() / 1000)

const remoteInstance: ProviderInstanceRecord = {
  id: "inst-remote",
  kind: "openai-compatible",
  name: "Remote",
  url: "https://api.example.com/v1",
  hasApiKey: true,
  apiKey: "sk-secret-value",
  createdAt: now,
  updatedAt: now,
}

const providerInstanceRepository = {
  list: vi.fn(async () => [remoteInstance]),
  findById: vi.fn(async (id: string) =>
    id === remoteInstance.id ? remoteInstance : null,
  ),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(async () => {}),
} as unknown as ProviderInstanceRepository

const seedConversation = () => {
  sqlite
    .prepare(
      "INSERT INTO characters (id, name, created_at, updated_at) VALUES ('char-1', 'Lyra', ?, ?)",
    )
    .run(unixNow, unixNow)
  sqlite
    .prepare(
      "INSERT INTO character_versions (id, character_id, name, description, greeting, version_number, created_at) VALUES ('ver-1', 'char-1', 'Lyra', 'Guardián', 'Hola', 1, ?)",
    )
    .run(unixNow)
  sqlite
    .prepare(
      "INSERT INTO conversations (id, version_id, created_at, updated_at) VALUES ('conv-1', 'ver-1', ?, ?)",
    )
    .run(unixNow, unixNow)
}

const insertMemory = (id: string) => {
  sqlite
    .prepare(
      `INSERT INTO memories
        (id, conversation_id, actor, title, description, priority, created_by, updated_by, created_at, updated_at)
       VALUES (?, 'conv-1', 'Nadie', ?, 'Un hecho.', 5, 'assistant', 'system', ?, ?)`,
    )
    .run(id, `Memoria ${id}`, unixNow, unixNow)
}

const buildUseCases = (locality: "local" | "remote" | null = "remote") => {
  const settings = new DrizzleSettingsRepository(db)
  const embeddingRepository = new DrizzleMemoryEmbeddingRepository(db)
  const resolveLocality = vi.fn(async () => locality)
  const configure = new ConfigureEmbeddingUseCase(
    settings,
    providerInstanceRepository,
    {
      onTargetChanged: vi.fn(),
      onTargetCleared: vi.fn(),
      resolveLocality,
      embeddingRepository,
    },
  )
  const getConfig = new GetEmbeddingConfigUseCase(
    settings,
    providerInstanceRepository,
    embeddingRepository,
    resolveLocality,
  )
  return { settings, embeddingRepository, configure, getConfig, resolveLocality }
}

const remoteInput = {
  provider: "openai-compatible" as const,
  providerInstanceId: "inst-remote",
  models: { openaiCompatible: "text-embedding-3-small" },
}

beforeAll(() => {
  runMigrations(db)
  seedConversation()
})

beforeEach(() => {
  sqlite.prepare("DELETE FROM settings").run()
  sqlite.prepare("DELETE FROM memory_embeddings").run()
  sqlite.prepare("DELETE FROM memories").run()
})

afterAll(() => {
  sqlite.close()
  rmSync(root, { recursive: true, force: true })
})

describe("embedding guardrails integration", () => {
  it("requires confirmation with the real pending memory count before switching to a remote target", async () => {
    insertMemory("mem-1")
    insertMemory("mem-2")
    insertMemory("mem-3")
    const { configure, getConfig } = buildUseCases("remote")

    await expect(configure.execute(remoteInput)).rejects.toMatchObject({
      code: "REMOTE_REINDEX_CONFIRMATION_REQUIRED",
      statusCode: 409,
      details: { pendingMemories: 3 },
    })

    const before = await getConfig.execute()
    expect(before).toMatchObject({
      provider: null,
      enabled: false,
      targetLocality: null,
    })

    await configure.execute({
      ...remoteInput,
      confirmRemoteReindex: true,
    })

    const after = await getConfig.execute()
    expect(after).toMatchObject({
      provider: "openai-compatible",
      providerInstanceId: "inst-remote",
      enabled: true,
      targetLocality: "remote",
      reindex: {
        status: "pending",
        target: {
          provider: "openai-compatible",
          providerInstanceId: "inst-remote",
          model: "text-embedding-3-small",
        },
      },
    })
  })

  it("round-trips persisted guardrails through GET without clearing the pending reindex", async () => {
    insertMemory("mem-1")
    insertMemory("mem-2")
    const { configure, getConfig } = buildUseCases("remote")

    await configure.execute({
      ...remoteInput,
      confirmRemoteReindex: true,
    })
    await configure.execute({
      ...remoteInput,
      retry: { enabled: false, maxAttempts: 4 },
      remoteReindexLimit: 350,
    })

    const result = await getConfig.execute()

    expect(result).toMatchObject({
      provider: "openai-compatible",
      targetLocality: "remote",
      retry: { enabled: false, maxAttempts: 4 },
      remoteReindexLimit: 350,
      dimension: null,
      reindex: { status: "pending" },
    })
  })
})
