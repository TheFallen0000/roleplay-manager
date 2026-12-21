import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { buildDatabase, runMigrations } from "../../../../config/database"
import { DrizzleMessageEmbeddingRepository } from "./drizzle-message-embedding.repository"

const root = mkdtempSync(join(tmpdir(), "rm-message-embedding-perf-"))
const db = buildDatabase(join(root, "test.db"))
const sqlite = (
  db as unknown as {
    $client: {
      prepare: (sql: string) => {
        all: (...params: unknown[]) => Record<string, unknown>[]
        run: (...params: unknown[]) => unknown
        close: () => void
      }
      close: () => void
    }
  }
).$client

const nowSeconds = Math.floor(
  new Date("2026-12-20T12:00:00.000Z").getTime() / 1000,
)
const target = {
  provider: "ollama",
  model: "nomic-embed-text",
  dimension: 3,
}

const seed = () => {
  sqlite
    .prepare(
      "INSERT INTO characters (id, name, created_at, updated_at) VALUES ('char-1', 'Lyra', ?, ?)",
    )
    .run(nowSeconds, nowSeconds)
  sqlite
    .prepare(
      "INSERT INTO character_versions (id, character_id, name, description, greeting, version_number, created_at) VALUES ('ver-1', 'char-1', 'Lyra', 'Guardián', 'Hola', 1, ?)",
    )
    .run(nowSeconds)
  for (let index = 0; index < 3; index += 1) {
    const conversationId = `conv-${index}`
    sqlite
      .prepare(
        "INSERT INTO conversations (id, version_id, created_at, updated_at) VALUES (?, 'ver-1', ?, ?)",
      )
      .run(conversationId, nowSeconds, nowSeconds)
    for (let messageIndex = 0; messageIndex < 5; messageIndex += 1) {
      const messageId = `msg-${index}-${messageIndex}`
      sqlite
        .prepare(
          `INSERT INTO messages (id, conversation_id, role, content, position, created_at)
           VALUES (?, ?, 'user', ?, ?, ?)`,
        )
        .run(
          messageId,
          conversationId,
          "Contenido de mensaje suficientemente largo para el índice.",
          messageIndex,
          nowSeconds,
        )
      sqlite
        .prepare(
          `INSERT INTO message_embeddings
            (message_id, chunk_index, conversation_id, start_offset, end_offset,
             provider, model, dimension, vector, text_hash, created_at, updated_at)
           VALUES (?, 0, ?, 0, 40, ?, ?, ?, ?, 'hash', ?, ?)`,
        )
        .run(
          messageId,
          conversationId,
          target.provider,
          target.model,
          target.dimension,
          Buffer.from(new Float32Array([1, 0, 0]).buffer),
          nowSeconds,
          nowSeconds,
        )
    }
  }
}

const queryPlan = (sql: string, ...params: unknown[]): string =>
  sqlite
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => String((row as { detail?: unknown }).detail ?? ""))
    .join("\n")

beforeAll(() => {
  runMigrations(db)
  seed()
})

afterAll(() => {
  sqlite.close()
  rmSync(root, { recursive: true, force: true })
})

describe("message embedding query performance", () => {
  it("uses the conversation target index for scoped chunk reads", () => {
    const plan = queryPlan(
      `SELECT * FROM message_embeddings
       WHERE conversation_id = ? AND provider = ? AND model = ? AND dimension = ?`,
      "conv-0",
      target.provider,
      target.model,
      target.dimension,
    )

    expect(plan).toContain("message_embeddings_conversation_target_idx")
  })

  it("aggregates countStatus and countStatusGlobal in a single query each", async () => {
    const repository = new DrizzleMessageEmbeddingRepository(db)
    const client = sqlite as unknown as {
      prepare: (sql: string) => unknown
    }
    const originalPrepare = client.prepare.bind(sqlite)
    let prepareCalls = 0
    client.prepare = (sql: string) => {
      prepareCalls += 1
      return originalPrepare(sql)
    }

    try {
      prepareCalls = 0
      await repository.countStatus("conv-0", target)
      expect(prepareCalls).toBe(1)

      prepareCalls = 0
      await repository.countStatusGlobal(target)
      expect(prepareCalls).toBe(1)
    } finally {
      client.prepare = originalPrepare
    }
  })
})
