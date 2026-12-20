import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { EXPORT_SCHEMA_VERSION } from "@workspace/shared/types/export"

import { buildDatabase, runMigrations } from "../../config/database"

const migrationsDir = fileURLToPath(new URL(".", import.meta.url))
const root = mkdtempSync(join(tmpdir(), "rm-migration-0025-"))
const db = buildDatabase(join(root, "test.db"))
const sqlite = (
  db as unknown as {
    $client: {
      prepare: (sql: string) => {
        all: (...params: unknown[]) => Record<string, unknown>[]
        get: (...params: unknown[]) => Record<string, unknown> | undefined
        run: (...params: unknown[]) => unknown
      }
      close: () => void
    }
  }
).$client

const nowSeconds = Math.floor(
  new Date("2026-12-20T12:00:00.000Z").getTime() / 1000,
)

const readJournal = (): {
  entries: Array<{
    idx: number
    version: string
    tag: string
    breakpoints: boolean
  }>
} =>
  JSON.parse(
    readFileSync(join(migrationsDir, "meta", "_journal.json"), "utf8"),
  ) as {
    entries: Array<{
      idx: number
      version: string
      tag: string
      breakpoints: boolean
    }>
  }

const columnInfo = (table: string): Array<Record<string, unknown>> =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all()

const columnsOf = (table: string): string[] =>
  columnInfo(table).map((row) => String(row.name))

const foreignKeysOf = (table: string): Array<Record<string, unknown>> =>
  sqlite.prepare(`PRAGMA foreign_key_list(${table})`).all()

const indexColumnsOf = (index: string): string[] =>
  sqlite
    .prepare(`PRAGMA index_info(${index})`)
    .all()
    .map((row) => String(row.name))

const seedConversation = () => {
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
}

const insertMessage = (id: string, position: number) =>
  sqlite
    .prepare(
      `INSERT INTO messages (id, conversation_id, role, content, position, created_at)
       VALUES (?, 'conv-1', 'user', ?, ?, ?)`,
    )
    .run(id, `Mensaje ${id} con contenido suficiente para el índice.`, position, nowSeconds)

const insertChunk = (messageId: string, chunkIndex: number) =>
  sqlite
    .prepare(
      `INSERT INTO message_embeddings
        (message_id, chunk_index, conversation_id, start_offset, end_offset,
         provider, model, dimension, vector, text_hash, created_at, updated_at)
       VALUES (?, ?, 'conv-1', 0, 10, 'ollama', 'nomic-embed-text', 3, ?, 'hash-1', ?, ?)`,
    )
    .run(
      messageId,
      chunkIndex,
      Buffer.from(new Float32Array([0.5, -0.25, 0.75]).buffer),
      nowSeconds,
      nowSeconds,
    )

describe("migration 0025_message_embeddings", () => {
  beforeAll(() => {
    runMigrations(db)
    seedConversation()
  })

  afterAll(() => {
    sqlite.close()
    rmSync(root, { recursive: true, force: true })
  })

  it("registers idx 25 version 6 with breakpoints and ships the SQL + snapshot", () => {
    const journal = readJournal()
    const entry = journal.entries.find((item) => item.idx === 25)

    expect(entry).toMatchObject({
      idx: 25,
      version: "6",
      breakpoints: true,
    })
    expect(entry?.tag).toMatch(/^0025_/)

    const files = readdirSync(migrationsDir)
    expect(files.some((file) => /^0025_.*\.sql$/.test(file))).toBe(true)
    expect(
      existsSync(join(migrationsDir, "meta", "0025_snapshot.json")),
    ).toBe(true)
  })

  it("creates message_embeddings with the 12 derived columns", () => {
    expect(columnsOf("message_embeddings")).toEqual([
      "message_id",
      "chunk_index",
      "conversation_id",
      "start_offset",
      "end_offset",
      "provider",
      "model",
      "dimension",
      "vector",
      "text_hash",
      "created_at",
      "updated_at",
    ])

    const vectorColumn = columnInfo("message_embeddings").find(
      (row) => row.name === "vector",
    )
    expect(String(vectorColumn?.type).toLowerCase()).toContain("blob")

    for (const name of [
      "chunk_index",
      "start_offset",
      "end_offset",
      "dimension",
      "created_at",
      "updated_at",
    ]) {
      const column = columnInfo("message_embeddings").find(
        (row) => row.name === name,
      )
      expect(String(column?.type).toLowerCase(), name).toContain("int")
    }
  })

  it("uses (message_id, chunk_index) as primary key", () => {
    const info = columnInfo("message_embeddings")
    const messageId = info.find((row) => row.name === "message_id")
    const chunkIndex = info.find((row) => row.name === "chunk_index")

    expect(messageId).toMatchObject({ pk: 1 })
    expect(chunkIndex).toMatchObject({ pk: 2 })
  })

  it("cascades message and conversation deletion", () => {
    const foreignKeys = foreignKeysOf("message_embeddings")
    expect(
      foreignKeys.find((row) => row.from === "message_id"),
    ).toMatchObject({
      table: "messages",
      from: "message_id",
      on_delete: "CASCADE",
    })
    expect(
      foreignKeys.find((row) => row.from === "conversation_id"),
    ).toMatchObject({
      table: "conversations",
      from: "conversation_id",
      on_delete: "CASCADE",
    })
  })

  it("creates the conversation target index in the exact column order", () => {
    const indexes = sqlite
      .prepare("PRAGMA index_list(message_embeddings)")
      .all()
      .map((row) => String(row.name))

    expect(indexes).toContain("message_embeddings_conversation_target_idx")
    expect(
      indexColumnsOf("message_embeddings_conversation_target_idx"),
    ).toEqual(["conversation_id", "provider", "model", "dimension"])
  })

  it("deletes derived chunks when the message or conversation is deleted", () => {
    insertMessage("msg-cascade", 0)
    insertChunk("msg-cascade", 0)

    expect(
      sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM message_embeddings WHERE message_id = 'msg-cascade'",
        )
        .get(),
    ).toMatchObject({ count: 1 })
    sqlite.prepare("DELETE FROM messages WHERE id = 'msg-cascade'").run()
    expect(
      sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM message_embeddings WHERE message_id = 'msg-cascade'",
        )
        .get(),
    ).toMatchObject({ count: 0 })

    insertMessage("msg-conv-cascade", 1)
    insertChunk("msg-conv-cascade", 0)
    sqlite.prepare("DELETE FROM conversations WHERE id = 'conv-1'").run()
    expect(
      sqlite
        .prepare("SELECT COUNT(*) AS count FROM message_embeddings")
        .get(),
    ).toMatchObject({ count: 0 })
  })

  it("leaves memory_embeddings and EXPORT_SCHEMA_VERSION untouched", () => {
    expect(columnsOf("memory_embeddings")).toEqual([
      "memory_id",
      "provider",
      "model",
      "dimension",
      "vector",
      "text_hash",
      "created_at",
      "updated_at",
    ])
    const memoryIndexes = sqlite
      .prepare("PRAGMA index_list(memory_embeddings)")
      .all()
      .map((row) => String(row.name))
    expect(memoryIndexes.length).toBeGreaterThan(0)
    expect(EXPORT_SCHEMA_VERSION).toBe(1)
  })
})
