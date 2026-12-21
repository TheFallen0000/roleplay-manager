import { describe, expect, it } from "vitest"

import type { MessageRagReindexStateDTO } from "@workspace/shared/types/embedding"

import {
  MESSAGE_RAG_REINDEX_STATE_KEY,
  createIdleMessageRagReindexState,
  isValidMessageRagReindexStateJson,
  parseMessageRagReindexState,
  serializeMessageRagReindexState,
} from "./message-rag-reindex-state"

const IDLE: MessageRagReindexStateDTO = {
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

const COMPLETED: MessageRagReindexStateDTO = {
  status: "completed",
  target: {
    provider: "ollama",
    providerInstanceId: null,
    model: "nomic-embed-text",
  },
  startedAt: "2026-12-20T10:00:00.000Z",
  finishedAt: "2026-12-20T10:00:05.000Z",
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

describe("message rag reindex state", () => {
  it("uses the dedicated settings key", () => {
    expect(MESSAGE_RAG_REINDEX_STATE_KEY).toBe("message_rag_reindex_state")
    expect(createIdleMessageRagReindexState()).toEqual(IDLE)
  })

  it("treats null or missing JSON as idle", () => {
    expect(parseMessageRagReindexState(null)).toEqual(IDLE)
    expect(parseMessageRagReindexState(undefined)).toEqual(IDLE)
    expect(isValidMessageRagReindexStateJson(null)).toBe(false)
    expect(isValidMessageRagReindexStateJson(undefined)).toBe(false)
  })

  it("round-trips every field of a valid state", () => {
    const serialized = serializeMessageRagReindexState(COMPLETED)

    expect(typeof serialized).toBe("string")
    expect(parseMessageRagReindexState(serialized)).toEqual(COMPLETED)
    expect(isValidMessageRagReindexStateJson(serialized)).toBe(true)
  })

  it("keeps the provider instance and the interrupted error code", () => {
    const interrupted: MessageRagReindexStateDTO = {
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
      parseMessageRagReindexState(
        serializeMessageRagReindexState(interrupted),
      ),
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
    [
      "a target without a model",
      JSON.stringify({
        ...COMPLETED,
        target: { provider: "ollama", providerInstanceId: null },
      }),
    ],
    [
      "an unknown target provider",
      JSON.stringify({
        ...COMPLETED,
        target: { provider: "nope", providerInstanceId: null, model: "m" },
      }),
    ],
    [
      "a non-boolean limitReached",
      JSON.stringify({ ...COMPLETED, limitReached: "yes" }),
    ],
  ])("falls back to idle for %s", (_label, json) => {
    expect(parseMessageRagReindexState(json)).toEqual(IDLE)
    expect(isValidMessageRagReindexStateJson(json)).toBe(false)
  })

  it("never copies unknown fields such as message text, vectors or API keys", () => {
    const sentinel = "S148_SECRET_MESSAGE_TEXT"
    const payload = JSON.stringify({
      ...COMPLETED,
      messageText: sentinel,
      chunkText: sentinel,
      vector: [sentinel],
      apiKey: sentinel,
    })

    const parsed = parseMessageRagReindexState(payload)

    expect(parsed).toEqual(COMPLETED)
    expect(JSON.stringify(parsed)).not.toContain(sentinel)
  })

  it("serializes the exact documented key order without limitReached when false", () => {
    const serialized = serializeMessageRagReindexState(COMPLETED)

    expect(Object.keys(JSON.parse(serialized))).toEqual([
      "status",
      "target",
      "startedAt",
      "finishedAt",
      "indexed",
      "failed",
      "missing",
      "errorCode",
    ])
    expect(JSON.parse(serialized)).toEqual(COMPLETED_WITHOUT_FLAG)
    expect(JSON.parse(serialized)).not.toHaveProperty("limitReached")
  })

  it("serializes limitReached only when it is true", () => {
    const limited: MessageRagReindexStateDTO = {
      ...COMPLETED,
      limitReached: true,
    }

    expect(JSON.parse(serializeMessageRagReindexState(limited))).toEqual({
      ...COMPLETED_WITHOUT_FLAG,
      limitReached: true,
    })
  })

  it("omits limitReached for non-limited and non-completed states", () => {
    const states: MessageRagReindexStateDTO[] = [
      IDLE,
      { ...COMPLETED, status: "pending", finishedAt: null, missing: null },
      { ...COMPLETED, status: "running", finishedAt: null, missing: null },
      { ...COMPLETED, status: "failed", errorCode: "unknown" },
      COMPLETED,
      COMPLETED_WITHOUT_FLAG,
    ]

    for (const state of states) {
      expect(
        JSON.parse(serializeMessageRagReindexState(state)),
      ).not.toHaveProperty("limitReached")
    }
  })

  it("parses a missing limitReached as false and round-trips true and false", () => {
    const absent = parseMessageRagReindexState(
      JSON.stringify(COMPLETED_WITHOUT_FLAG),
    )
    expect(absent.limitReached).toBe(false)
    expect(absent).toEqual(COMPLETED)

    const falseRoundTrip = parseMessageRagReindexState(
      serializeMessageRagReindexState(COMPLETED),
    )
    expect(falseRoundTrip).toEqual(COMPLETED)
    expect(falseRoundTrip.limitReached).toBe(false)

    const limited: MessageRagReindexStateDTO = {
      ...COMPLETED,
      limitReached: true,
    }
    const trueRoundTrip = parseMessageRagReindexState(
      serializeMessageRagReindexState(limited),
    )
    expect(trueRoundTrip).toEqual(limited)
    expect(trueRoundTrip.limitReached).toBe(true)
  })
})
