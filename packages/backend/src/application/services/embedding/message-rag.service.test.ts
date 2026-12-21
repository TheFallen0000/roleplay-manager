import { createHash } from "node:crypto"

import { describe, expect, it, vi } from "vitest"

import { parseOoc } from "@workspace/shared/lib/ooc-parser"
import {
  MESSAGE_RAG_VERSION,
  chunkMessageText,
} from "@workspace/shared/lib/message-rag"

import { Message } from "../../../domain/entities/message.entity"
import type { Logger } from "../../../domain/ports/logger.port"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingRepository,
  MessageEmbeddingWrite,
} from "../../../domain/ports/message-embedding.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { MemoryEmbeddingService } from "./memory-embedding.service"
import {
  DETERMINISTIC_EMBEDDING_DIMENSION,
  embeddingVectorForText,
} from "../../../test-utils/deterministic-embedding"
import { MessageRagService } from "./message-rag.service"

const now = new Date("2026-12-20T12:00:00.000Z")
const config = {
  provider: "ollama",
  providerInstanceId: null,
  model: "deterministic-embed",
  dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
}

const expectedHash = (text: string): string =>
  createHash("sha256")
    .update(`${MESSAGE_RAG_VERSION}\n${text}`)
    .digest("hex")

const buildMessage = (overrides: {
  id?: string
  content?: string
  role?: "user" | "assistant"
  position?: number
} = {}): Message =>
  Message.create({
    id: overrides.id ?? "msg-1",
    conversationId: "conv-1",
    role: overrides.role ?? "user",
    content:
      overrides.content ??
      "El dragón escupe fuego sobre la arboleda y guarda una promesa antigua.",
    position: overrides.position ?? 0,
    alternatives: [],
    alternativesCursor: 0,
    createdAt: now,
    editedAt: null,
  })

const buildMessageRepository = (messages: Message[] = []) => {
  const store = new Map(messages.map((message) => [message.id, message]))
  const findByIds = vi.fn(async (ids: string[]) =>
    ids
      .map((id) => store.get(id))
      .filter((message): message is Message => message !== undefined),
  )
  const findByConversationId = vi.fn(async (conversationId: string) =>
    [...store.values()].filter(
      (message) => message.conversationId === conversationId,
    ),
  )
  const repository = {
    findById: vi.fn(async (id: string) => store.get(id) ?? null),
    findByIds,
    findByConversationId,
  } as unknown as MessageRepository
  return { repository, store, findByIds, findByConversationId }
}

const buildEmbeddingRepository = () => {
  const rowsByMessage = new Map<string, MessageEmbeddingRecord[]>()
  const replaceForMessage = vi.fn(
    async (messageId: string, records: MessageEmbeddingWrite[]) => {
      rowsByMessage.set(
        messageId,
        records.map((record) => ({
          ...record,
          createdAt: now,
          updatedAt: now,
        })),
      )
    },
  )
  const findByMessageIds = vi.fn(async (ids: string[]) =>
    ids.flatMap((id) => rowsByMessage.get(id) ?? []),
  )
  const deleteByMessageIds = vi.fn(async (ids: string[]) => {
    for (const id of ids) rowsByMessage.delete(id)
  })
  const repository = {
    replaceForMessage,
    findByMessageIds,
    deleteByMessageIds,
    listMissingMessagesForConversation: vi.fn(async () => []),
    findChunksForConversation: vi.fn(async () => []),
    countStatus: vi.fn(async () => ({
      indexedMessages: 0,
      missingMessages: 0,
    })),
    countStatusGlobal: vi.fn(async () => ({
      indexedMessages: 0,
      missingMessages: 0,
    })),
  } as unknown as MessageEmbeddingRepository
  return { repository, rowsByMessage, replaceForMessage, findByMessageIds }
}

const buildEmbeddingService = () => {
  const embedTexts = vi.fn(async (input: { texts: string[]; config: unknown }) => ({
    vectors: input.texts.map((text) =>
      Float32Array.from(embeddingVectorForText(text)),
    ),
    dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
  }))
  const service = {
    embedTexts,
    embedQuery: vi.fn(async () => null),
    embedMemory: vi.fn(async () => null),
    textHash: vi.fn(() => "unused"),
  } as unknown as MemoryEmbeddingService & { embedTexts: typeof embedTexts }
  return { service, embedTexts }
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

const buildService = (params: {
  messages?: Message[]
  logger?: Logger
} = {}) => {
  const messageRepository = buildMessageRepository(params.messages)
  const embeddingRepository = buildEmbeddingRepository()
  const embeddingService = buildEmbeddingService()
  const logger = params.logger ?? buildLogger()
  const service = new MessageRagService({
    repository: embeddingRepository.repository,
    embeddingService: embeddingService.service,
    messageRepository: messageRepository.repository,
    logger,
  })
  return {
    service,
    ...messageRepository,
    ...embeddingRepository,
    embeddingService: embeddingService.service,
    embedTexts: embeddingService.embedTexts,
    logger,
  }
}

describe("MessageRagService", () => {
  it("SVC1: embeds the displayed content after stripping OOC with a versioned hash", async () => {
    const displayed =
      "// oculto // El wyrm exhala llamas sobre la arboleda con una herida antigua."
    const raw = "Contenido base que no debe embeberse.";
    const base = buildMessage({ content: displayed })
    const regenerated = base.regenerate(raw)
    const message = regenerated.cyclePrev()
    expect(message.content).toBe(displayed)
    expect(message.rawContent).toBe(raw)
    const harness = buildService({ messages: [message] })

    const writes = await harness.service.embedMessage({
      message,
      config,
    })

    const cleaned = parseOoc(displayed).cleanedContent
    const chunks = chunkMessageText(displayed)
    expect(chunks.length).toBeGreaterThan(0)
    expect(writes).not.toBeNull()
    expect(writes?.length).toBe(chunks.length)

    const embeddedTexts = harness.embedTexts.mock.calls[0]?.[0].texts ?? []
    expect(embeddedTexts).toEqual(chunks.map((chunk) => chunk.text))
    expect(embeddedTexts.join(" ")).toBe(cleaned)
    expect(embeddedTexts.join(" ")).not.toContain("//")
    expect(embeddedTexts.join(" ")).not.toContain(raw)

    const first = writes![0]!
    expect(first).toMatchObject({
      messageId: "msg-1",
      chunkIndex: 0,
      conversationId: "conv-1",
      startOffset: 0,
      endOffset: cleaned.length,
      provider: config.provider,
      model: config.model,
      dimension: config.dimension,
      textHash: expectedHash(embeddedTexts[0]!),
    })
    expect(first).not.toHaveProperty("text")
    expect(harness.replaceForMessage).toHaveBeenCalledTimes(1)
    expect(harness.replaceForMessage).toHaveBeenCalledWith(
      "msg-1",
      expect.any(Array),
    )
    expect(harness.rowsByMessage.get("msg-1")).toHaveLength(writes!.length)
  })

  it("SVC1: resolves messages under 32 clean characters with zero chunks and no provider call", async () => {
    const shortMessage = buildMessage({ content: "Corto // pero con OOC //" })
    const oocOnly = buildMessage({
      id: "msg-2",
      content: `// ${"x".repeat(80)} //`,
      position: 1,
    })
    const harness = buildService({ messages: [shortMessage, oocOnly] })

    await expect(
      harness.service.embedMessage({ message: shortMessage, config }),
    ).resolves.toEqual([])
    await expect(
      harness.service.embedMessage({ message: oocOnly, config }),
    ).resolves.toEqual([])
    expect(harness.embedTexts).not.toHaveBeenCalled()
    expect(harness.replaceForMessage).toHaveBeenCalledTimes(2)
    expect(harness.replaceForMessage).toHaveBeenNthCalledWith(
      1,
      shortMessage.id,
      [],
    )
    expect(harness.replaceForMessage).toHaveBeenNthCalledWith(
      2,
      oocOnly.id,
      [],
    )
  })

  it("SVC1: swallows provider failures and never throws or writes", async () => {
    const message = buildMessage()
    const harness = buildService({ messages: [message] })
    harness.embedTexts.mockResolvedValueOnce(null as never)

    await expect(
      harness.service.embedMessage({ message, config }),
    ).resolves.toBeNull()
    expect(harness.replaceForMessage).not.toHaveBeenCalled()
  })

  it("SVC2: re-reads with findByIds once and drops the write when the message was edited", async () => {
    const message = buildMessage()
    const harness = buildService({ messages: [message] })
    harness.embedTexts.mockImplementationOnce(async (input) => {
      const current = harness.store.get(message.id)!
      harness.store.set(
        message.id,
        current.withContent("El wyrm exhala llamas sobre la arboleda con otra promesa."),
      )
      return {
        vectors: input.texts.map((text) =>
          Float32Array.from(embeddingVectorForText(text)),
        ),
        dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
      }
    })

    await expect(
      harness.service.embedMessage({ message, config }),
    ).resolves.toBeNull()
    expect(harness.findByIds).toHaveBeenCalledTimes(1)
    expect(harness.findByIds).toHaveBeenCalledWith(["msg-1"])
    expect(harness.replaceForMessage).not.toHaveBeenCalled()
  })

  it("SVC2: drops the write when the message was deleted before the conditional check", async () => {
    const message = buildMessage()
    const harness = buildService({ messages: [message] })
    harness.embedTexts.mockImplementationOnce(async (input) => {
      harness.store.delete(message.id)
      return {
        vectors: input.texts.map((text) =>
          Float32Array.from(embeddingVectorForText(text)),
        ),
        dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
      }
    })

    await expect(
      harness.service.embedMessage({ message, config }),
    ).resolves.toBeNull()
    expect(harness.findByIds).toHaveBeenCalledTimes(1)
    expect(harness.replaceForMessage).not.toHaveBeenCalled()
  })

  it("SVC2: writes when the re-read message still has the same displayed content", async () => {
    const message = buildMessage()
    const harness = buildService({ messages: [message] })

    const writes = await harness.service.embedMessage({ message, config })

    expect(writes).not.toBeNull()
    expect(harness.findByIds).toHaveBeenCalledTimes(1)
    expect(harness.replaceForMessage).toHaveBeenCalledTimes(1)
  })

  it("SVC3: replaces the complete chunk set when a message shrinks", async () => {
    const message = buildMessage({
      content: "Contenido breve que cabe en un solo chunk determinista del mensaje.",
    })
    const harness = buildService({ messages: [message] })
    harness.rowsByMessage.set(
      message.id,
      [0, 1, 2].map((chunkIndex) => ({
        messageId: message.id,
        chunkIndex,
        conversationId: "conv-1",
        startOffset: chunkIndex * 10,
        endOffset: chunkIndex * 10 + 10,
        provider: config.provider,
        model: config.model,
        dimension: config.dimension,
        vector: Float32Array.from([1, 0, 0]),
        textHash: `old-${chunkIndex}`,
        createdAt: now,
        updatedAt: now,
      })),
    )

    const writes = await harness.service.embedMessage({ message, config })

    expect(writes).toHaveLength(1)
    expect(harness.replaceForMessage).toHaveBeenCalledTimes(1)
    const [messageId, records] = harness.replaceForMessage.mock.calls[0]!
    expect(messageId).toBe(message.id)
    expect(records).toHaveLength(1)
    expect(records[0]?.chunkIndex).toBe(0)
    expect(harness.rowsByMessage.get(message.id)).toHaveLength(1)
    expect(harness.rowsByMessage.get(message.id)?.[0]?.chunkIndex).toBe(0)
  })

  it("SVC4: propagates the active dimension, provider and model to every row", async () => {
    const message = buildMessage()
    const custom = {
      ...config,
      provider: "openai-compatible",
      model: "custom-embed-model",
      dimension: 4,
    }
    const harness = buildService({ messages: [message] })
    harness.embedTexts.mockResolvedValueOnce({
      vectors: [
        Float32Array.from([1, 0, 0, 0]),
      ],
      dimension: 4,
    })

    const writes = await harness.service.embedMessage({
      message,
      config: custom,
    })

    expect(writes).toHaveLength(1)
    expect(writes![0]).toMatchObject({
      provider: "openai-compatible",
      model: "custom-embed-model",
      dimension: 4,
    })
    expect(harness.rowsByMessage.get(message.id)?.[0]).toMatchObject({
      provider: "openai-compatible",
      model: "custom-embed-model",
      dimension: 4,
    })
  })

  it("SVC4: uses the returned dimension when the config dimension is unknown", async () => {
    const message = buildMessage()
    const harness = buildService({ messages: [message] })

    const writes = await harness.service.embedMessage({
      message,
      config: { ...config, dimension: null },
    })

    expect(writes?.[0]?.dimension).toBe(DETERMINISTIC_EMBEDDING_DIMENSION)
  })

  it("SVC4: rejects a vector whose length differs from the configured dimension", async () => {
    const message = buildMessage()
    const harness = buildService({ messages: [message] })
    harness.embedTexts.mockResolvedValueOnce({
      vectors: [Float32Array.from([1, 0, 0])],
      dimension: 3,
    })

    await expect(
      harness.service.embedMessage({
        message,
        config: { ...config, dimension: 8 },
      }),
    ).resolves.toBeNull()
    expect(harness.replaceForMessage).not.toHaveBeenCalled()
  })

  it("PRV1: logs and persisted writes never contain message text, vectors as text or keys", async () => {
    const sentinel = "S148_SECRET_MESSAGE_TEXT"
    const message = buildMessage({
      content: `${sentinel} el dragón escupe fuego sobre la arboleda antigua.`,
    })
    const logger = buildLogger()
    const harness = buildService({ messages: [message], logger })

    const writes = await harness.service.embedMessage({ message, config })

    expect(writes).not.toBeNull()
    const logged = JSON.stringify([
      ...logger.debug.mock.calls,
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
    ])
    expect(logged).not.toContain(sentinel)
    expect(JSON.stringify(writes)).not.toContain(sentinel)
    expect(JSON.stringify(writes)).not.toContain("sk-secret")
  })

  it("EAG4: bounds a lazy backfill request to the provided limit", async () => {
    const messages = Array.from({ length: 40 }, (_, index) =>
      buildMessage({
        id: `msg-${index}`,
        content: `Mensaje histórico ${index} con contenido suficiente para embeder sin problemas.`,
        position: index,
      }),
    )
    const harness = buildService({ messages })

    const processed = await harness.service.backfillMessages({
      messages,
      config,
      limit: 10,
    })

    expect(processed).toBeLessThanOrEqual(10)
    expect(harness.replaceForMessage.mock.calls.length).toBeLessThanOrEqual(10)
    expect(harness.replaceForMessage).toHaveBeenCalled()
  })
})
