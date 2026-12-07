import { describe, expect, it } from "vitest"

import type { EmbeddingReindexStateDTO } from "@workspace/shared/types/embedding"

import {
  parseEmbeddingReindexState,
  serializeEmbeddingReindexState,
} from "./embedding-reindex-state"

const IDLE: EmbeddingReindexStateDTO = {
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
}

const COMPLETED: EmbeddingReindexStateDTO = {
  status: "completed",
  target: {
    provider: "ollama",
    providerInstanceId: null,
    model: "nomic-embed-text",
  },
  startedAt: "2026-12-06T10:00:00.000Z",
  finishedAt: "2026-12-06T10:00:05.000Z",
  indexed: 12,
  failed: 2,
  missing: 3,
  errorCode: null,
}

describe("embedding reindex state", () => {
  it("treats null or missing JSON as idle", () => {
    expect(parseEmbeddingReindexState(null)).toEqual(IDLE)
    expect(parseEmbeddingReindexState(undefined)).toEqual(IDLE)
  })

  it("round-trips every field of a valid state", () => {
    const serialized = serializeEmbeddingReindexState(COMPLETED)

    expect(typeof serialized).toBe("string")
    expect(parseEmbeddingReindexState(serialized)).toEqual(COMPLETED)
  })

  it("keeps the provider instance and the interrupted error code", () => {
    const interrupted: EmbeddingReindexStateDTO = {
      ...COMPLETED,
      status: "running",
      target: {
        provider: "openai-compatible",
        providerInstanceId: "inst-1",
        model: "text-embedding-3-small",
      },
      finishedAt: null,
      missing: null,
      errorCode: "interrupted",
    }

    expect(
      parseEmbeddingReindexState(serializeEmbeddingReindexState(interrupted)),
    ).toEqual(interrupted)
  })

  it.each([
    ["malformed JSON", "{"],
    ["a JSON primitive", '"completed"'],
    ["a JSON array", "[]"],
    ["an unknown status", JSON.stringify({ ...COMPLETED, status: "queued" })],
    ["an unknown error code", JSON.stringify({ ...COMPLETED, errorCode: "boom" })],
    ["a non-numeric counter", JSON.stringify({ ...COMPLETED, indexed: "12" })],
    ["a negative counter", JSON.stringify({ ...COMPLETED, failed: -1 })],
    ["a target without a model", JSON.stringify({ ...COMPLETED, target: { provider: "ollama", providerInstanceId: null } })],
    ["an unknown target provider", JSON.stringify({ ...COMPLETED, target: { provider: "nope", providerInstanceId: null, model: "m" } })],
  ])("falls back to idle for %s", (_label, json) => {
    expect(parseEmbeddingReindexState(json)).toEqual(IDLE)
  })

  it("never copies unknown fields such as memory text, vectors or API keys", () => {
    const sentinel = "S142_SECRET_MEMORY_TEXT"
    const payload = JSON.stringify({
      ...COMPLETED,
      memoryText: sentinel,
      title: sentinel,
      description: sentinel,
      vector: [sentinel],
      apiKey: sentinel,
    })

    const parsed = parseEmbeddingReindexState(payload)

    expect(parsed).toEqual(COMPLETED)
    expect(JSON.stringify(parsed)).not.toContain(sentinel)
  })

  it("serializes without leaking extra content", () => {
    const serialized = serializeEmbeddingReindexState(COMPLETED)

    expect(serialized).not.toContain("S142_SECRET_MEMORY_TEXT")
    expect(JSON.parse(serialized)).toEqual(COMPLETED)
  })
})
