import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { buildDatabase, runMigrations } from "../../config/database"

const migrationsDir = fileURLToPath(new URL(".", import.meta.url))
const root = mkdtempSync(join(tmpdir(), "rm-migration-0024-"))
const legacyMigrationsDir = join(root, "legacy-migrations")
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
  new Date("2026-12-19T12:00:00.000Z").getTime() / 1000,
)

const readJournal = (): {
  entries: Array<{ idx: number; version: string; tag: string; breakpoints: boolean }>
} =>
  JSON.parse(
    readFileSync(join(migrationsDir, "meta", "_journal.json"), "utf8"),
  ) as {
    entries: Array<{ idx: number; version: string; tag: string; breakpoints: boolean }>
  }

const columnInfo = (table: string): Array<Record<string, unknown>> =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all()

const columnOf = (table: string, name: string) =>
  columnInfo(table).find((row) => row.name === name)

const indexNames = (table: string): string[] =>
  sqlite
    .prepare(`PRAGMA index_list(${table})`)
    .all()
    .map((row) => String(row.name))

const prepareLegacyMigrations = () => {
  const journal = readJournal()
  const legacyEntries = journal.entries.filter((entry) => entry.idx <= 23)
  mkdirSync(join(legacyMigrationsDir, "meta"), { recursive: true })
  for (const entry of legacyEntries) {
    copyFileSync(
      join(migrationsDir, `${entry.tag}.sql`),
      join(legacyMigrationsDir, `${entry.tag}.sql`),
    )
  }
  writeFileSync(
    join(legacyMigrationsDir, "meta", "_journal.json"),
    JSON.stringify({ ...journal, entries: legacyEntries }, null, 2),
  )
}

const seedBase = () => {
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
}

const seedLegacyConversation = (id: string, threshold: number) => {
  sqlite
    .prepare(
      "INSERT INTO conversations (id, version_id, compaction_threshold, created_at, updated_at) VALUES (?, 'ver-1', ?, ?, ?)",
    )
    .run(id, threshold, nowSeconds, nowSeconds)
}

describe("migration 0024_context_overrides", () => {
  beforeAll(() => {
    prepareLegacyMigrations()
    // Apply the pre-S144 schema first so the backfill sees legacy rows.
    runMigrations(db, legacyMigrationsDir)
    seedBase()
    seedLegacyConversation("conv-80", 80)
    seedLegacyConversation("conv-85", 85)
    runMigrations(db, migrationsDir)
  })

  afterAll(() => {
    sqlite.close()
    rmSync(root, { recursive: true, force: true })
  })

  it("registers idx 24 version 6 with breakpoints and ships the SQL + snapshot", () => {
    const journal = readJournal()
    const entry = journal.entries.find((item) => item.idx === 24)

    expect(entry).toMatchObject({
      idx: 24,
      version: "6",
      breakpoints: true,
    })
    expect(entry?.tag).toMatch(/^0024_/)

    const files = readdirSync(migrationsDir)
    expect(files.some((file) => /^0024_.*\.sql$/.test(file))).toBe(true)
    expect(
      existsSync(join(migrationsDir, "meta", "0024_snapshot.json")),
    ).toBe(true)
  })

  it("adds the three nullable override columns", () => {
    for (const columnName of [
      "memory_override",
      "summary_output_override",
      "summary_memory_override",
    ]) {
      const column = columnOf("conversations", columnName)
      expect(column, columnName).toBeDefined()
      expect(column, columnName).toMatchObject({ notnull: 0 })
      expect(column?.dflt_value, columnName).toBeNull()
    }
  })

  it("adds a NOT NULL explicit flag defaulting to 0", () => {
    const column = columnOf("conversations", "compaction_threshold_explicit")

    expect(column).toBeDefined()
    expect(column).toMatchObject({ notnull: 1 })
    expect(String(column?.dflt_value)).toBe("0")
  })

  it("backfills the explicit flag from the stored threshold and leaves overrides NULL", () => {
    const at80 = sqlite
      .prepare(
        "SELECT compaction_threshold, compaction_threshold_explicit, memory_override, summary_output_override, summary_memory_override FROM conversations WHERE id = 'conv-80'",
      )
      .get()
    expect(at80).toMatchObject({
      compaction_threshold: 80,
      compaction_threshold_explicit: 0,
      memory_override: null,
      summary_output_override: null,
      summary_memory_override: null,
    })

    const at85 = sqlite
      .prepare(
        "SELECT compaction_threshold, compaction_threshold_explicit, memory_override, summary_output_override, summary_memory_override FROM conversations WHERE id = 'conv-85'",
      )
      .get()
    expect(at85).toMatchObject({
      compaction_threshold: 85,
      compaction_threshold_explicit: 1,
      memory_override: null,
      summary_output_override: null,
      summary_memory_override: null,
    })
  })

  it("keeps the add-only shape without rebuilding conversations or its indexes", () => {
    expect(columnOf("conversations", "compaction_threshold")).toBeDefined()
    expect(columnOf("conversations", "context_policy")).toBeDefined()

    const indexes = indexNames("conversations")
    expect(indexes).toEqual(
      expect.arrayContaining([
        "conversations_updated_at_idx",
        "conversations_version_id_idx",
        "conversations_provider_instance_idx",
      ]),
    )
  })
})
