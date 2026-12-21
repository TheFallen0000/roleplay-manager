import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { buildDatabase, runMigrations } from "../../../../config/database"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingWrite,
} from "../../../../../domain/ports/message-embedding.repository"
import { DrizzleMessageEmbeddingRepository } from "./drizzle-message-embedding.repository"

const root = mkdtempSync(join(tmpdir(), "rm-message-embedding-repository-"))
const db = buildDatabase(join(root, "test.db"))
const sqlite = (
  db as unknown as {
    $client: {
      prepare: (sql: string) => {
        run: (...params: unknown[]) => unknown
        all: (...params: unknown[]) => Record<string, unknown>[]
        close: () => void
      }
      close: () => void
    }
  }
).$client

const now = new Date("2026-12-20T12:00:00.000Z")
const unixNow = Math.floor(now.getTime() / 1000)

const targetA = { provider: "ollama", model: "nomic-embed-text", dimension: 3 }
const targetB = {
  provider: "openai-compatible",
  model: "text-embedding-3-small",
  dimension: 3,
}

const seedConversations = () => {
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
  for (const id of ["conv-1", "conv-2", "conv-empty"]) {
    sqlite
      .prepare(
        "INSERT INTO conversations (id, version_id, created_at, updated_at) VALUES (?, 'ver-1', ?, ?)",
      )
      .run(id, unixNow, unixNow)
  }
}

const insertMessage = (
  id: string,
  conversationId: string,
  content: string,
  position = 0,
) =>
  sqlite
    .prepare(
      `INSERT INTO messages (id, conversation_id, role, content, position, created_at)
       VALUES (?, ?, 'user', ?, ?, ?)`,
    )
    .run(id, conversationId, content, position, unixNow)

const seedStandardMessages = () => {
  insertMessage("m-long1", "conv-1", "L".repeat(40), 0)
  insertMessage("m-long2", "conv-1", "M".repeat(40), 1)
  insertMessage("m-stale", "conv-1", "S".repeat(40), 2)
  insertMessage("m-short", "conv-1", "short", 3)
  insertMessage("m-wrong", "conv-1", "W".repeat(40), 4)
  insertMessage("m-c2", "conv-2", "C".repeat(40), 0)
  insertMessage("m-c2b", "conv-2", "D".repeat(40), 1)
}

const makeWrite = (
  overrides: Partial<MessageEmbeddingWrite> = {},
): MessageEmbeddingWrite => ({
  messageId: "m-long1",
  chunkIndex: 0,
  conversationId: "conv-1",
  startOffset: 0,
  endOffset: 40,
  provider: targetA.provider,
  model: targetA.model,
  dimension: targetA.dimension,
  vector: Float32Array.from([0.5, -0.25, 0.75]),
  textHash: "hash-1",
  ...overrides,
})

const rowIds = (rows: MessageEmbeddingRecord[]): string[] =>
  rows.map((row) => `${row.messageId}#${row.chunkIndex}`).sort()

beforeAll(() => {
  runMigrations(db)
  seedConversations()
})

beforeEach(() => {
  sqlite.prepare("DELETE FROM message_embeddings").run()
  sqlite.prepare("DELETE FROM messages").run()
})

afterAll(() => {
  sqlite.close()
  rmSync(root, { recursive: true, force: true })
})

describe("DrizzleMessageEmbeddingRepository", () => {
  it("REP1: replaceForMessage round-trips vectors and replaces a shrinking chunk set", async () => {
    seedStandardMessages()
    const repository = new DrizzleMessageEmbeddingRepository(db)

    await repository.replaceForMessage("m-long1", [
      makeWrite({ chunkIndex: 0 }),
      makeWrite({ chunkIndex: 1, startOffset: 20, textHash: "hash-2" }),
      makeWrite({ chunkIndex: 2, startOffset: 40, textHash: "hash-3" }),
    ])

    let rows = await repository.findByMessageIds(["m-long1"])
    expect(rowIds(rows)).toEqual(["m-long1#0", "m-long1#1", "m-long1#2"])
    const first = rows.find((row) => row.chunkIndex === 0)!
    expect(first).toMatchObject({
      messageId: "m-long1",
      chunkIndex: 0,
      conversationId: "conv-1",
      startOffset: 0,
      endOffset: 40,
      provider: "ollama",
      model: "nomic-embed-text",
      dimension: 3,
      textHash: "hash-1",
    })
    expect(first.vector).toBeInstanceOf(Float32Array)
    expect(first.vector[0]).toBeCloseTo(0.5, 6)
    expect(first.vector[1]).toBeCloseTo(-0.25, 6)
    expect(first.vector[2]).toBeCloseTo(0.75, 6)
    expect(first.createdAt).toBeInstanceOf(Date)
    expect(first.updatedAt).toBeInstanceOf(Date)

    await repository.replaceForMessage("m-long1", [
      makeWrite({ chunkIndex: 0, endOffset: 12, textHash: "hash-shrunk" }),
    ])

    rows = await repository.findByMessageIds(["m-long1"])
    expect(rowIds(rows)).toEqual(["m-long1#0"])
    expect(rows[0]?.textHash).toBe("hash-shrunk")
  })

  it("REP1: keeps the previous set when the replacement fails inside the transaction", async () => {
    seedStandardMessages()
    const repository = new DrizzleMessageEmbeddingRepository(db)
    await repository.replaceForMessage("m-long1", [makeWrite()])

    await expect(
      repository.replaceForMessage("m-long1", [
        makeWrite({ chunkIndex: 0, textHash: "new" }),
        makeWrite({ chunkIndex: 0, textHash: "duplicate" }),
      ]),
    ).rejects.toThrow()

    const rows = await repository.findByMessageIds(["m-long1"])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textHash).toBe("hash-1")
  })

  it("REP2: finds by message ids and scopes conversation chunks to the active target", async () => {
    seedStandardMessages()
    const repository = new DrizzleMessageEmbeddingRepository(db)
    await repository.replaceForMessage("m-long1", [
      makeWrite({ chunkIndex: 0 }),
      makeWrite({ chunkIndex: 1, startOffset: 20, textHash: "hash-2" }),
    ])
    await repository.replaceForMessage("m-stale", [
      makeWrite({ messageId: "m-stale", textHash: "stale-hash" }),
    ])
    await repository.replaceForMessage("m-long2", [
      makeWrite({
        messageId: "m-long2",
        provider: targetB.provider,
        model: targetB.model,
      }),
    ])
    await repository.replaceForMessage("m-c2", [
      makeWrite({ messageId: "m-c2", conversationId: "conv-2" }),
    ])

    expect(
      rowIds(await repository.findByMessageIds(["m-long1", "m-stale", "missing"])),
    ).toEqual(["m-long1#0", "m-long1#1", "m-stale#0"])
    await expect(repository.findByMessageIds([])).resolves.toEqual([])

    expect(
      rowIds(await repository.findChunksForConversation("conv-1", targetA)),
    ).toEqual(["m-long1#0", "m-long1#1", "m-stale#0"])
    expect(
      rowIds(await repository.findChunksForConversation("conv-2", targetA)),
    ).toEqual(["m-c2#0"])

    const missing = await repository.listMissingMessagesForConversation(
      "conv-1",
      targetA,
    )
    expect(missing.sort()).toEqual(["m-long2", "m-wrong"])

    const allMissing = await repository.listMissingMessagesForConversation(
      "conv-1",
      { ...targetA, dimension: null },
    )
    expect(allMissing.sort()).toEqual([
      "m-long1",
      "m-long2",
      "m-stale",
      "m-wrong",
    ])
  })

  it("REP3: counts in-scope messages without counting hash staleness or duplicate chunks", async () => {
    seedStandardMessages()
    const repository = new DrizzleMessageEmbeddingRepository(db)
    await repository.replaceForMessage("m-long1", [
      makeWrite({ chunkIndex: 0 }),
      makeWrite({ chunkIndex: 1, startOffset: 20, textHash: "hash-2" }),
    ])
    await repository.replaceForMessage("m-stale", [
      makeWrite({ messageId: "m-stale", textHash: "stale-hash" }),
    ])
    await repository.replaceForMessage("m-long2", [
      makeWrite({
        messageId: "m-long2",
        provider: targetB.provider,
        model: targetB.model,
      }),
    ])
    await repository.replaceForMessage("m-short", [
      makeWrite({ messageId: "m-short", endOffset: 5 }),
    ])
    await repository.replaceForMessage("m-c2", [
      makeWrite({ messageId: "m-c2", conversationId: "conv-2" }),
    ])

    await expect(repository.countStatus("conv-1", targetA)).resolves.toEqual({
      indexedMessages: 2,
      missingMessages: 2,
    })
    await expect(repository.countStatus("conv-2", targetA)).resolves.toEqual({
      indexedMessages: 1,
      missingMessages: 1,
    })
    await expect(repository.countStatusGlobal(targetA)).resolves.toEqual({
      indexedMessages: 3,
      missingMessages: 3,
    })
    await expect(
      repository.countStatusGlobal({ ...targetA, dimension: null }),
    ).resolves.toEqual({ indexedMessages: 0, missingMessages: 6 })
    await expect(
      repository.countStatus("conv-empty", targetA),
    ).resolves.toEqual({ indexedMessages: 0, missingMessages: 0 })
  })

  it("REP3: returns zeroes globally when there are no messages", async () => {
    const repository = new DrizzleMessageEmbeddingRepository(db)

    await expect(repository.countStatusGlobal(targetA)).resolves.toEqual({
      indexedMessages: 0,
      missingMessages: 0,
    })
  })

  it("REP4: deletes chunks by message ids and cascades message/conversation deletion", async () => {
    seedStandardMessages()
    const repository = new DrizzleMessageEmbeddingRepository(db)
    await repository.replaceForMessage("m-long1", [makeWrite()])
    await repository.replaceForMessage("m-long2", [
      makeWrite({ messageId: "m-long2" }),
    ])

    await repository.deleteByMessageIds(["m-long1"])
    await repository.deleteByMessageIds([])
    expect(await repository.findByMessageIds(["m-long1", "m-long2"])).toHaveLength(
      1,
    )

    sqlite.prepare("DELETE FROM messages WHERE id = 'm-long2'").run()
    expect(await repository.findByMessageIds(["m-long2"])).toEqual([])

    const cascadeConversation = "conv-cascade"
    sqlite
      .prepare(
        "INSERT INTO conversations (id, version_id, created_at, updated_at) VALUES (?, 'ver-1', ?, ?)",
      )
      .run(cascadeConversation, unixNow, unixNow)
    insertMessage("m-cascade", cascadeConversation, "E".repeat(40), 0)
    await repository.replaceForMessage("m-cascade", [
      makeWrite({ messageId: "m-cascade", conversationId: cascadeConversation }),
    ])
    expect(await repository.findByMessageIds(["m-cascade"])).toHaveLength(1)

    sqlite
      .prepare("DELETE FROM conversations WHERE id = ?")
      .run(cascadeConversation)
    expect(await repository.findByMessageIds(["m-cascade"])).toEqual([])
  })
})
