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
  limitReached: false,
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
  limitReached: false,
}

const COMPLETED_WITHOUT_FLAG = (() => {
  const { limitReached: _limitReached, ...rest } = COMPLETED
  return rest
})()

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
    ["a non-boolean limitReached", JSON.stringify({ ...COMPLETED, limitReached: "yes" })],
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
    expect(JSON.parse(serialized)).toEqual(COMPLETED_WITHOUT_FLAG)
    expect(JSON.parse(serialized)).not.toHaveProperty("limitReached")
  })

  it("serializes limitReached only when it is true", () => {
    const limited: EmbeddingReindexStateDTO = {
      ...COMPLETED,
      limitReached: true,
    }

    expect(JSON.parse(serializeEmbeddingReindexState(limited))).toEqual({
      ...COMPLETED_WITHOUT_FLAG,
      limitReached: true,
    })
  })

  it("omits limitReached for non-limited and non-completed states", () => {
    const states: EmbeddingReindexStateDTO[] = [
      IDLE,
      { ...COMPLETED, status: "pending", finishedAt: null, missing: null },
      { ...COMPLETED, status: "running", finishedAt: null, missing: null },
      { ...COMPLETED, status: "failed", errorCode: "unknown" },
      COMPLETED,
      COMPLETED_WITHOUT_FLAG,
    ]

    for (const state of states) {
      expect(JSON.parse(serializeEmbeddingReindexState(state))).not.toHaveProperty(
        "limitReached",
      )
    }
  })

  it("parses a missing limitReached as false and round-trips true and false", () => {
    const absent = parseEmbeddingReindexState(
      JSON.stringify(COMPLETED_WITHOUT_FLAG),
    )
    expect(absent.limitReached).toBe(false)
    expect(absent).toEqual(COMPLETED)

    const falseRoundTrip = parseEmbeddingReindexState(
      serializeEmbeddingReindexState(COMPLETED),
    )
    expect(falseRoundTrip).toEqual(COMPLETED)
    expect(falseRoundTrip.limitReached).toBe(false)

    const limited: EmbeddingReindexStateDTO = {
      ...COMPLETED,
      limitReached: true,
    }
    const trueRoundTrip = parseEmbeddingReindexState(
      serializeEmbeddingReindexState(limited),
    )
    expect(trueRoundTrip).toEqual(limited)
    expect(trueRoundTrip.limitReached).toBe(true)
  })
})
