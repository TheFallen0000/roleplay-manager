import { createHash } from "node:crypto"

import { describe, expect, it, vi } from "vitest"

import { parseOoc } from "@workspace/shared/lib/ooc-parser"
import {
  MESSAGE_RAG_VERSION,
  chunkMessageText,
} from "@workspace/shared/lib/message-rag"

import { Conversation } from "../../domain/entities/conversation.entity"
import { Message } from "../../domain/entities/message.entity"
import { Summary } from "../../domain/entities/summary.entity"
import type { Logger } from "../../domain/ports/logger.port"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingRepository,
} from "../../domain/ports/message-embedding.repository"
import type { MessageRepository } from "../../domain/ports/message.repository"
import type { MemoryEmbeddingService } from "./embedding/memory-embedding.service"
import {
  DETERMINISTIC_EMBEDDING_DIMENSION,
  DETERMINISTIC_EMBEDDING_MODEL,
  embeddingVectorForText,
} from "../../test-utils/deterministic-embedding"
import { MessageRagRetrievalService } from "./message-rag-retrieval.service"

const now = new Date("2026-12-20T12:00:00.000Z")
const config = {
  provider: "ollama",
  providerInstanceId: null,
  model: DETERMINISTIC_EMBEDDING_MODEL,
  dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
}

const buildConversation = (overrides: { contextWindow?: number | null } = {}) =>
  Conversation.create({
    id: "conv-1",
    versionId: "ver-1",
    title: null,
    titleSource: null,
    model: "llama3",
    provider: "ollama",
    providerInstanceId: null,
    recentMessageCount: 10,
    summaryFrequency: 20,
    contextWindow:
      "contextWindow" in overrides ? overrides.contextWindow : 8_000,
    compactionThreshold: 80,
    temperature: 0.7,
    maxTokens: 2_048,
    topP: 0.9,
    frequencyPenalty: 0,
    presencePenalty: 0,
    stopSequences: [],
    memoryProposalMode: "auto",
    createdAt: now,
    updatedAt: now,
  })

const buildMessage = (
  id: string,
  role: "user" | "assistant",
  content: string,
  position: number,
): Message =>
  Message.create({
    id,
    conversationId: "conv-1",
    role,
    content,
    position,
    alternatives: [],
    alternativesCursor: 0,
    createdAt: now,
    editedAt: null,
  })

const buildSummary = (content: string): Summary =>
  Summary.reconstruct({
    id: "sum-1",
    conversationId: "conv-1",
    content,
    firstMessageId: "msg-old-0",
    lastMessageId: "msg-old-9",
    model: "llama3",
    provider: "ollama",
    createdAt: now,
    editedAt: null,
  })

const hashFor = (text: string): string =>
  createHash("sha256")
    .update(`${MESSAGE_RAG_VERSION}\n${text}`)
    .digest("hex")

const target = {
  provider: config.provider,
  model: config.model,
  dimension: config.dimension,
}

const rowsForMessage = (
  message: Message,
  options: { hashOverride?: (text: string) => string } = {},
): MessageEmbeddingRecord[] => {
  const clean = parseOoc(message.content).cleanedContent
  const chunks = chunkMessageText(message.content)
  return chunks.map((chunk, index) => ({
    messageId: message.id,
    chunkIndex: index,
    conversationId: message.conversationId,
    startOffset: chunk.start,
    endOffset: chunk.end,
    provider: target.provider,
    model: target.model,
    dimension: target.dimension,
    vector: Float32Array.from(embeddingVectorForText(chunk.text)),
    textHash: (options.hashOverride ?? hashFor)(chunk.text || clean),
    createdAt: now,
    updatedAt: now,
  }))
}

const buildLogger = () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  }
  vi.mocked(logger.child).mockReturnValue(logger as unknown as Logger)
  return logger
}

const buildHarness = (params: {
  rows?: MessageEmbeddingRecord[]
  messages?: Message[]
  activeMessages?: Message[]
  pendingMessages?: Message[]
  excludeMessageId?: string | null
  summary?: Summary | null
  conversation?: Conversation
  embedResult?: Float32Array | null | (() => Promise<Float32Array | null>)
  backfill?: ReturnType<typeof vi.fn>
  logger?: Logger
  findChunks?: ReturnType<typeof vi.fn>
} = {}) => {
  const rows = params.rows ?? []
  const messages = params.messages ?? []
  const byId = new Map(messages.map((message) => [message.id, message]))
  const findChunksForConversation = vi.fn(
    params.findChunks ??
      (async (_conversationId: string, t: typeof target) =>
        rows.filter(
          (row) =>
            row.provider === t.provider &&
            row.model === t.model &&
            row.dimension === t.dimension,
        )),
  )
  const messageEmbeddingRepository = {
    findChunksForConversation,
    replaceForMessage: vi.fn(async () => {}),
    findByMessageIds: vi.fn(async () => []),
    listMissingMessagesForConversation: vi.fn(async () => []),
    countStatus: vi.fn(async () => ({
      indexedMessages: 0,
      missingMessages: 0,
    })),
    countStatusGlobal: vi.fn(async () => ({
      indexedMessages: 0,
      missingMessages: 0,
    })),
    deleteByMessageIds: vi.fn(async () => {}),
  } as unknown as MessageEmbeddingRepository
  const findByIds = vi.fn(async (ids: string[]) =>
    ids
      .map((id) => byId.get(id))
      .filter((message): message is Message => message !== undefined),
  )
  const findByConversationId = vi.fn(async () => messages)
  const messageRepository = {
    findByIds,
    findByConversationId,
    create: vi.fn(async (m: Message) => m),
    findById: vi.fn(async (id: string) => byId.get(id) ?? null),
    findLastByConversationId: vi.fn(async () => messages.at(-1) ?? null),
    update: vi.fn(async (m: Message) => m),
    deleteById: vi.fn(async () => {}),
    deleteAfterPosition: vi.fn(async () => {}),
    clearAlternatives: vi.fn(async () => {}),
  } as unknown as MessageRepository
  const embedQuery = vi.fn(async ({ text }: { text: string }) => {
    if (params.embedResult === undefined) {
      return Float32Array.from(embeddingVectorForText(text))
    }
    if (typeof params.embedResult === "function") return params.embedResult()
    return params.embedResult
  })
  const embeddingService = {
    embedQuery,
  } as unknown as MemoryEmbeddingService
  const backfillMessages = params.backfill ?? vi.fn(async () => 0)
  const messageRagService = { backfillMessages }
  const logger = params.logger ?? buildLogger()
  const service = new MessageRagRetrievalService({
    messageEmbeddingRepository,
    messageRepository,
    embeddingService,
    messageRagService: messageRagService as never,
    logger,
  })
  return {
    service,
    embedQuery,
    findChunksForConversation,
    findByIds,
    findByConversationId,
    backfillMessages,
    messageRagService,
    logger,
    rows,
  }
}

const retrievalInput = (
  overrides: Partial<Parameters<MessageRagRetrievalService["retrieve"]>[0]> = {},
) => ({
  conversation: buildConversation(),
  summary: null,
  messages: [],
  pendingMessages: [],
  excludeMessageId: null,
  embedding: config,
  ...overrides,
})

describe("MessageRagRetrievalService", () => {
  it("RET3: excludes active, pending and excluded messages and classifies duplicate/stale/below-threshold", async () => {
    const query = "El wyrm exhala llamas sobre la arboleda."
    const pending = buildMessage("msg-pending", "user", query, 20)
    const semantic = buildMessage(
      "msg-semantic",
      "assistant",
      "El dragón escupe fuego en el bosque y recuerda una promesa antigua.",
      1,
    )
    const duplicate = buildMessage(
      "msg-duplicate",
      "assistant",
      "El juramento secreto de los antiguos guardianes.",
      2,
    )
    const below = buildMessage(
      "msg-below",
      "user",
      "El mercado vende especias y telas en la ciudad lejana.",
      3,
    )
    const stale = buildMessage(
      "msg-stale",
      "assistant",
      "El dragón escupe fuego en el bosque con una promesa antigua.",
      4,
    )
    const active = buildMessage(
      "msg-active",
      "assistant",
      "El dragón escupe fuego en el bosque con una promesa antigua.",
      5,
    )
    const excluded = buildMessage(
      "msg-excluded",
      "assistant",
      "El dragón escupe fuego en el bosque con una promesa antigua.",
      6,
    )
    const rows = [
      ...rowsForMessage(semantic),
      ...rowsForMessage(duplicate),
      ...rowsForMessage(below),
      ...rowsForMessage(stale, { hashOverride: () => "stale-hash" }),
      ...rowsForMessage(active),
      ...rowsForMessage(excluded),
    ]
    const duplicateSummary = buildSummary(
      "Recordamos el juramento secreto de los antiguos guardianes y seguimos.",
    )
    const harness = buildHarness({
      rows,
      messages: [semantic, duplicate, below, stale, active, excluded],
      activeMessages: [pending, active],
      pendingMessages: [pending],
      excludeMessageId: "msg-excluded",
      summary: duplicateSummary,
    })

    const result = await harness.service.retrieve(
      retrievalInput({
        messages: [pending, active],
        pendingMessages: [pending],
        excludeMessageId: "msg-excluded",
        summary: duplicateSummary,
      }),
    )

    expect(result).not.toBeNull()
    const selection = result!.selection
    const ids = new Set(selection.map((entry) => entry.messageId))
    expect(ids.has("msg-semantic")).toBe(true)
    expect(ids.has("msg-active")).toBe(false)
    expect(ids.has("msg-pending")).toBe(false)
    expect(ids.has("msg-excluded")).toBe(false)
    expect(
      selection.find((entry) => entry.messageId === "msg-semantic"),
    ).toMatchObject({
      included: true,
      reason: "semantic",
      position: 1,
      chunkIndex: 0,
    })
    expect(
      selection.find((entry) => entry.messageId === "msg-duplicate"),
    ).toMatchObject({ included: false, reason: "duplicate" })
    expect(
      selection.find((entry) => entry.messageId === "msg-below"),
    ).toMatchObject({ included: false, reason: "below-threshold" })
    expect(
      selection.find((entry) => entry.messageId === "msg-stale"),
    ).toMatchObject({ included: false, reason: "stale" })
    expect(result!.excerpts.map((excerpt) => excerpt.messageId)).toEqual([
      "msg-semantic",
    ])
    expect(harness.findByIds).toHaveBeenCalledTimes(1)
  })

  it("RET3: keeps one chunk per message and orders semantically by score desc then message id asc", async () => {
    const query = "El wyrm exhala llamas sobre la arboleda."
    const multi = buildMessage(
      "msg-multi",
      "assistant",
      `${"mercado telas especias ciudad lejana ".repeat(12)}\n\n${"dragon fuego bosque promesa antigua ".repeat(12)}`,
      1,
    )
    const chunks = chunkMessageText(multi.content)
    expect(chunks.length).toBeGreaterThan(1)
    const clean = parseOoc(multi.content).cleanedContent
    const rows = chunks.map((chunk, index) => ({
      messageId: multi.id,
      chunkIndex: index,
      conversationId: "conv-1",
      startOffset: chunk.start,
      endOffset: chunk.end,
      provider: target.provider,
      model: target.model,
      dimension: target.dimension,
      vector: Float32Array.from(
        embeddingVectorForText(
          chunk.text.includes("dragon") ? query : chunk.text,
        ),
      ),
      textHash: hashFor(clean.slice(chunk.start, chunk.end)),
      createdAt: now,
      updatedAt: now,
    }))
    const tieA = buildMessage(
      "msg-a",
      "assistant",
      "El dragón escupe fuego en el bosque y guarda una promesa antigua.",
      2,
    )
    const tieB = buildMessage(
      "msg-b",
      "assistant",
      "El dragón escupe fuego en el bosque y guarda una promesa antigua.",
      3,
    )
    const harness = buildHarness({
      rows: [...rows, ...rowsForMessage(tieA), ...rowsForMessage(tieB)],
      messages: [multi, tieA, tieB],
    })

    const result = await harness.service.retrieve(
      retrievalInput({
        messages: [buildMessage("msg-pending", "user", query, 20)],
        pendingMessages: [buildMessage("msg-pending", "user", query, 20)],
      }),
    )

    expect(result).not.toBeNull()
    const multiEntries = result!.selection.filter(
      (entry) => entry.messageId === "msg-multi",
    )
    expect(multiEntries).toHaveLength(1)
    expect(multiEntries[0]?.chunkIndex).toBe(1)
    const semanticEntries = result!.selection.filter(
      (entry) => entry.included && entry.reason === "semantic",
    )
    for (let index = 1; index < semanticEntries.length; index += 1) {
      const previous = semanticEntries[index - 1]!
      const current = semanticEntries[index]!
      expect(previous.score).toBeGreaterThanOrEqual(current.score)
      if (previous.score === current.score) {
        expect(previous.messageId.localeCompare(current.messageId)).toBeLessThanOrEqual(0)
      }
    }
  })

  it("RET3: caps candidates at 500 after sorting by score desc", async () => {
    const query = "El wyrm exhala llamas sobre la arboleda."
    const messages = Array.from({ length: 505 }, (_, index) =>
      buildMessage(
        `msg-${String(index).padStart(3, "0")}`,
        "assistant",
        index === 0
          ? "El dragón escupe fuego en el bosque con una promesa antigua."
          : `Detalle histórico número ${index} en la ciudad lejana del norte.`,
        1,
      ),
    )
    const rows = messages.flatMap((message) => rowsForMessage(message))
    const harness = buildHarness({ rows, messages })

    const result = await harness.service.retrieve(
      retrievalInput({
        messages: [buildMessage("msg-pending", "user", query, 20)],
        pendingMessages: [buildMessage("msg-pending", "user", query, 20)],
        countText: () => 0,
      }),
    )

    expect(result).not.toBeNull()
    expect(result!.excerpts.length).toBeLessThanOrEqual(500)
    expect(
      result!.selection.filter((entry) => entry.included).length,
    ).toBeLessThanOrEqual(500)
    expect(result!.excerpts.some((excerpt) => excerpt.messageId === "msg-000")).toBe(
      true,
    )
  })

  it("RET4: enforces MESSAGE_RAG_BUDGET, measures both locales and marks cut entries as budget", async () => {
    const query = "El wyrm exhala llamas sobre la arboleda."
    const messages = Array.from({ length: 12 }, (_, index) =>
      buildMessage(
        `msg-${index}`,
        "assistant",
        `El dragón escupe fuego en el bosque número ${index} con una promesa antigua y un juramento largo.`,
        index,
      ),
    )
    const rows = messages.flatMap((message) => rowsForMessage(message))
    const countText = vi.fn((text: string) => text.length)
    const harness = buildHarness({ rows, messages })

    const result = await harness.service.retrieve(
      retrievalInput({
        conversation: buildConversation({ contextWindow: 1_000 }),
        messages: [buildMessage("msg-pending", "user", query, 20)],
        pendingMessages: [buildMessage("msg-pending", "user", query, 20)],
        countText,
      }),
    )

    expect(result).not.toBeNull()
    expect(result!.budget).toBe(256)
    expect(result!.tokens).toBeLessThanOrEqual(result!.budget)
    expect(countText.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(result!.selection.some((entry) => entry.reason === "budget")).toBe(
      true,
    )
    expect(
      result!.selection
        .filter((entry) => entry.reason === "budget")
        .every((entry) => entry.included === false),
    ).toBe(true)
  })

  it.each([
    [8_000, 800],
    [1_000, 256],
    [100_000, 2048],
    [null, 512],
  ])("RET4: resolves budget %s as %i", async (contextWindow, budget) => {
    const pending = buildMessage(
      "msg-pending",
      "user",
      "El wyrm exhala llamas sobre la arboleda.",
      20,
    )
    const message = buildMessage(
      "msg-old",
      "assistant",
      "El dragón escupe fuego en el bosque con una promesa antigua.",
      1,
    )
    const harness = buildHarness({
      rows: rowsForMessage(message),
      messages: [message, pending],
    })

    const result = await harness.service.retrieve(
      retrievalInput({
        conversation: buildConversation({ contextWindow }),
        messages: [pending],
        pendingMessages: [pending],
      }),
    )

    expect(result).not.toBeNull()
    expect(result!.budget).toBe(budget)
  })

  it("RET1: skips the embedding query for short queries and uses pending or last user signal", async () => {
    const shortPending = buildMessage("msg-pending", "user", "hola", 20)
    const history = [
      buildMessage("msg-user", "user", "Busco el observatorio perdido.", 1),
      buildMessage("msg-assistant", "assistant", "La puerta está cerrada.", 2),
    ]
    const shortHarness = buildHarness({ messages: history })

    const shortResult = await shortHarness.service.retrieve(
      retrievalInput({
        messages: [...history, shortPending],
        pendingMessages: [shortPending],
      }),
    )
    expect(shortResult).toBeNull()
    expect(shortHarness.embedQuery).not.toHaveBeenCalled()

    const pendingQuery = "Consulta nueva sobre el wyrm y la arboleda."
    const pendingMessage = buildMessage("msg-pending-2", "user", pendingQuery, 21)
    const pendingHarness = buildHarness({ messages: history })
    await pendingHarness.service.retrieve(
      retrievalInput({
        messages: [...history, pendingMessage],
        pendingMessages: [pendingMessage],
      }),
    )
    expect(pendingHarness.embedQuery).toHaveBeenCalledWith(
      expect.objectContaining({ text: pendingQuery }),
    )

    const regenerateHarness = buildHarness({ messages: history })
    await regenerateHarness.service.retrieve(
      retrievalInput({ messages: history, pendingMessages: [] }),
    )
    expect(regenerateHarness.embedQuery).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Busco el observatorio perdido." }),
    )
  })

  it("RET3: returns null when disabled, without a target dimension or when the provider fails", async () => {
    const message = buildMessage(
      "msg-old",
      "assistant",
      "El dragón escupe fuego en el bosque con una promesa antigua.",
      1,
    )
    const disabled = buildHarness({
      rows: rowsForMessage(message),
      messages: [message],
    })
    await expect(
      disabled.service.retrieve(retrievalInput({ embedding: null })),
    ).resolves.toBeNull()

    const noDimension = buildHarness({
      rows: rowsForMessage(message),
      messages: [message],
    })
    await expect(
      noDimension.service.retrieve(
        retrievalInput({ embedding: { ...config, dimension: null } }),
      ),
    ).resolves.toBeNull()

    const failing = buildHarness({
      rows: rowsForMessage(message),
      messages: [message],
      embedResult: null,
    })
    await expect(
      failing.service.retrieve(
        retrievalInput({
          messages: [message],
          pendingMessages: [
            buildMessage(
              "msg-pending",
              "user",
              "El wyrm exhala llamas sobre la arboleda.",
              20,
            ),
          ],
        }),
      ),
    ).resolves.toBeNull()
    expect(failing.embedQuery).toHaveBeenCalled()
  })

  it("EAG4: schedules a bounded fire-and-forget backfill when candidates have no chunks and does not await it", async () => {
    const pending = buildMessage(
      "msg-pending",
      "user",
      "El wyrm exhala llamas sobre la arboleda.",
      20,
    )
    const oldMessage = buildMessage(
      "msg-old",
      "assistant",
      "El dragón escupe fuego en el bosque con una promesa antigua.",
      1,
    )
    const never = new Promise<number>(() => {})
    const backfill = vi.fn((_input: unknown) => never)
    const harness = buildHarness({
      rows: [],
      messages: [oldMessage, pending],
      findChunks: vi.fn(async () => []),
      backfill,
    })

    const microtaskRace = async (): Promise<"pending" | null> => {
      for (let index = 0; index < 200; index += 1) await Promise.resolve()
      return "pending"
    }
    const result = await Promise.race([
      harness.service.retrieve(
        retrievalInput({
          messages: [pending],
          pendingMessages: [pending],
        }),
      ),
      microtaskRace(),
    ])

    expect(result).toBeNull()
    expect(backfill).toHaveBeenCalledTimes(1)
    const call = backfill.mock.calls[0]?.[0] as {
      messages: Message[]
      config: typeof config
    }
    expect(call.config).toEqual(config)
    expect(call.messages.map((message) => message.id)).toEqual(["msg-old"])
  })

  it("PRV1: selection DTOs and logs never contain message text", async () => {
    const sentinel = "S148_SECRET_MESSAGE_TEXT"
    const query = "El wyrm exhala llamas sobre la arboleda."
    const message = buildMessage(
      "msg-semantic",
      "assistant",
      `El dragón escupe fuego ${sentinel} en el bosque con una promesa antigua.`,
      1,
    )
    const logger = buildLogger()
    const harness = buildHarness({
      rows: rowsForMessage(message),
      messages: [message],
      logger,
    })

    const result = await harness.service.retrieve(
      retrievalInput({
        messages: [buildMessage("msg-pending", "user", query, 20)],
        pendingMessages: [buildMessage("msg-pending", "user", query, 20)],
      }),
    )

    expect(result).not.toBeNull()
    expect(JSON.stringify(result!.selection)).not.toContain(sentinel)
    const logged = JSON.stringify([
      ...logger.debug.mock.calls,
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
    ])
    expect(logged).not.toContain(sentinel)
  })
})
