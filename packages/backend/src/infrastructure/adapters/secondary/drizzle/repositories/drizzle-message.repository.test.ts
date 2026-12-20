import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { buildDatabase, runMigrations } from "../../../../config/database"
import { DrizzleMessageRepository } from "./drizzle-message.repository"

const root = mkdtempSync(join(tmpdir(), "rm-message-repository-"))
const db = buildDatabase(join(root, "test.db"))
const sqlite = (
  db as unknown as {
    $client: {
      prepare: (sql: string) => {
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

beforeAll(() => {
  runMigrations(db)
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
  sqlite
    .prepare(
      "INSERT INTO conversations (id, version_id, created_at, updated_at) VALUES ('conv-1', 'ver-1', ?, ?)",
    )
    .run(nowSeconds, nowSeconds)
  for (let index = 0; index < 3; index += 1) {
    sqlite
      .prepare(
        `INSERT INTO messages (id, conversation_id, role, content, position, created_at)
         VALUES (?, 'conv-1', ?, ?, ?, ?)`,
      )
      .run(
        `msg-${index}`,
        index % 2 === 0 ? "user" : "assistant",
        `Mensaje ${index}`,
        index,
        nowSeconds,
      )
  }
})

afterAll(() => {
  sqlite.close()
  rmSync(root, { recursive: true, force: true })
})

describe("DrizzleMessageRepository.findByIds", () => {
  it("returns only existing messages in stored order with one bulk query", async () => {
    const repository = new DrizzleMessageRepository(db)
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
      sqlite.prepare("DELETE FROM messages WHERE id = 'msg-1'").run()
      prepareCalls = 0
      const messages = await repository.findByIds([
        "msg-0",
        "msg-1",
        "msg-2",
        "missing",
      ])

      expect(messages.map((message) => message.id)).toEqual(["msg-0", "msg-2"])
      expect(messages[0]?.role).toBe("user")
      expect(messages[1]?.position).toBe(2)
      expect(prepareCalls).toBe(1)

      prepareCalls = 0
      await expect(repository.findByIds([])).resolves.toEqual([])
      expect(prepareCalls).toBe(0)
    } finally {
      client.prepare = originalPrepare
      sqlite
        .prepare(
          `INSERT OR IGNORE INTO messages (id, conversation_id, role, content, position, created_at)
           VALUES ('msg-1', 'conv-1', 'assistant', 'Mensaje 1', 1, ?)`,
        )
        .run(nowSeconds)
    }
  })
})
