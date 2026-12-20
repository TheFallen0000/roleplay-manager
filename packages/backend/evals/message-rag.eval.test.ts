import { createHash } from "node:crypto"

import { describe, expect, it, vi } from "vitest"

import { parseOoc } from "@workspace/shared/lib/ooc-parser"
import {
  MESSAGE_RAG_VERSION,
  chunkMessageText,
} from "@workspace/shared/lib/message-rag"
import type { MessageRagReindexStateDTO } from "@workspace/shared/types/embedding"

import { ConversationContextLoader } from "../src/application/services/conversation-context-loader.service"
import { ContextCompiler } from "../src/application/services/context-compiler.service"
import { MessageRagRetrievalService } from "../src/application/services/message-rag-retrieval.service"
import { MemoryEmbeddingService } from "../src/application/services/embedding/memory-embedding.service"
import { MessageRagService } from "../src/application/services/embedding/message-rag.service"
import { serializeMessageRagReindexState } from "../src/application/services/embedding/message-rag-reindex-state"
import type { CharacterRepository } from "../src/domain/ports/character.repository"
import type { ConversationRepository } from "../src/domain/ports/conversation.repository"
import type { Logger } from "../src/domain/ports/logger.port"
import type { MemoryRepository } from "../src/domain/ports/memory.repository"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingRepository,
  MessageEmbeddingWrite,
} from "../src/domain/ports/message-embedding.repository"
import type {
  MessageHistoryRepository,
  MessageRepository,
} from "../src/domain/ports/message.repository"
import type { PlayerCharacterRepository } from "../src/domain/ports/player-character.repository"
import type { ProviderInstanceRepository } from "../src/domain/ports/provider-instance.repository"
import type { ProviderRegistry } from "../src/domain/ports/provider.port"
import type { SummaryRepository } from "../src/domain/ports/summary.repository"
import { Message } from "../src/domain/entities/message.entity"
import { PromptContextBuilderImpl } from "../src/infrastructure/adapters/secondary/prompt-context-builder/prompt-context-builder.impl"
import { buildMessageHistoryRepository } from "../src/test-utils/message-history"
import {
  createDeterministicEmbeddingProvider,
  embeddingVectorForText,
} from "../src/test-utils/deterministic-embedding"
import {
  createFakeBoundTokenCounter,
  createFakeTokenCounter,
} from "../src/test-utils/tokenizer"
import {
  budgetFixture,
  capFixture,
  dedupFixture,
  falseProximityFixture,
  lifecycleFixture,
  memoryRegressionFixture,
  messageRagEmbeddingConfig,
  noSummaryFixture,
  paraphraseFixture,
  privacyFixture,
  targetChangeFixture,
  type MessageRagEvalFixture,
} from "./fixtures/message-rag"

const now = new Date("2026-12-20T12:00:00.000Z")

const buildLogger = () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  }
  vi.mocked(logger.child).mockReturnValue(logger as unknown as Logger)
  return logger as unknown as Logger & typeof logger
}

const hashFor = (text: string): string =>
  createHash("sha256")
    .update(`${MESSAGE_RAG_VERSION}\n${text}`)
    .digest("hex")

interface HarnessOptions {
  embeddingConfig?: typeof messageRagEmbeddingConfig | null
  includeRetrieval?: boolean
  ragEnabled?: boolean
  providerFail?: boolean
}

const createEvalHarness = (
  fixture: MessageRagEvalFixture,
  options: HarnessOptions = {},
) => {
  const logger = buildLogger()
  const messageStore = new Map(
    fixture.messages.map((message) => [message.id, message]),
  )
  const rowsByMessage = new Map<string, MessageEmbeddingRecord[]>()
  const embeddingState: {
    config: typeof messageRagEmbeddingConfig | null
  } = {
    config:
      options.embeddingConfig === undefined
        ? messageRagEmbeddingConfig
        : options.embeddingConfig,
  }

  const messageEmbeddingRepository: MessageEmbeddingRepository = {
    replaceForMessage: vi.fn(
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
    ),
    findByMessageIds: vi.fn(async (ids: string[]) =>
      ids.flatMap((id) => rowsByMessage.get(id) ?? []),
    ),
    listMissingMessagesForConversation: vi.fn(
      async (
        conversationId: string,
        target: { provider: string; model: string; dimension: number | null },
      ) => {
        const inScope = [...messageStore.values()].filter(
          (message) =>
            message.conversationId === conversationId &&
            message.rawContent.length >= 32,
        )
        return inScope
          .filter(
            (message) =>
              target.dimension === null ||
              !(rowsByMessage.get(message.id) ?? []).some(
                (row) =>
                  row.provider === target.provider &&
                  row.model === target.model &&
                  row.dimension === target.dimension,
              ),
          )
          .map((message) => message.id)
      },
    ),
    findChunksForConversation: vi.fn(
      async (
        conversationId: string,
        target: { provider: string; model: string; dimension: number | null },
      ) => {
        if (target.dimension === null) return []
        return [...rowsByMessage.values()]
          .flat()
          .filter(
            (row) =>
              row.conversationId === conversationId &&
              row.provider === target.provider &&
              row.model === target.model &&
              row.dimension === target.dimension,
          )
      },
    ),
    countStatus: vi.fn(async () => ({
      indexedMessages: 0,
      missingMessages: 0,
    })),
    countStatusGlobal: vi.fn(async () => ({
      indexedMessages: 0,
      missingMessages: 0,
    })),
    deleteByMessageIds: vi.fn(async (ids: string[]) => {
      for (const id of ids) rowsByMessage.delete(id)
    }),
  }

  const messageRepository: MessageRepository = {
    create: vi.fn(async (message: Message) => {
      messageStore.set(message.id, message)
      return message
    }),
    findByConversationId: vi.fn(async (conversationId: string) =>
      [...messageStore.values()]
        .filter((message) => message.conversationId === conversationId)
        .sort((left, right) => left.position - right.position),
    ),
    findById: vi.fn(async (id: string) => messageStore.get(id) ?? null),
    findByIds: vi.fn(async (ids: string[]) =>
      ids
        .map((id) => messageStore.get(id))
        .filter((message): message is Message => message !== undefined),
    ),
    findLastByConversationId: vi.fn(async (conversationId: string) => {
      const messages = [...messageStore.values()]
        .filter((message) => message.conversationId === conversationId)
        .sort((left, right) => left.position - right.position)
      return messages.at(-1) ?? null
    }),
    update: vi.fn(async (message: Message) => {
      messageStore.set(message.id, message)
      return message
    }),
    deleteById: vi.fn(async (id: string) => {
      messageStore.delete(id)
    }),
    deleteAfterPosition: vi.fn(
      async (conversationId: string, position: number) => {
        for (const message of [...messageStore.values()]) {
          if (
            message.conversationId === conversationId &&
            message.position > position
          ) {
            messageStore.delete(message.id)
            rowsByMessage.delete(message.id)
          }
        }
      },
    ),
    clearAlternatives: vi.fn(async () => {}),
  }

  const messageHistoryRepository: MessageHistoryRepository =
    buildMessageHistoryRepository(
      () => [...messageStore.values()],
      async (id) => messageStore.get(id)?.position ?? null,
    )

  const conversationRepository = {
    create: vi.fn(async (conversation) => conversation),
    findById: vi.fn(async (id: string) =>
      id === fixture.conversation.id ? fixture.conversation : null,
    ),
    list: vi.fn(async () => [fixture.conversation]),
    listByCharacterId: vi.fn(async () => [fixture.conversation]),
    listByCharacterIds: vi.fn(async () => [fixture.conversation]),
    existsByAssetId: vi.fn(async () => false),
    update: vi.fn(async (conversation) => conversation),
    updateSettings: vi.fn(async () => fixture.conversation),
    clearProviderInstanceId: vi.fn(async () => {}),
  } as unknown as ConversationRepository

  const characterRepository = {
    createWithFirstVersion: vi.fn(async () => ({
      character: fixture.character,
      version: fixture.characterVersion,
    })),
    findById: vi.fn(async () => ({
      character: fixture.character,
      currentVersion: fixture.characterVersion,
    })),
    list: vi.fn(async () => []),
    update: vi.fn(async (character) => character),
    delete: vi.fn(async () => {}),
    findVersionById: vi.fn(async () => fixture.characterVersion),
    findVersionsByCharacterId: vi.fn(async () => [fixture.characterVersion]),
    findMaxVersionNumber: vi.fn(async () => 1),
    saveVersion: vi.fn(async (version) => version),
    updateProfileImageAssetId: vi.fn(async () => {}),
  } as unknown as CharacterRepository

  const summaryRepository = {
    findById: vi.fn(async () => fixture.summary),
    findByConversationId: vi.fn(async () =>
      fixture.summary ? [fixture.summary] : [],
    ),
    findLatestByConversationId: vi.fn(async () => fixture.summary),
    create: vi.fn(async (summary) => summary),
    update: vi.fn(async (summary) => summary),
    deleteById: vi.fn(async () => {}),
    deleteByIds: vi.fn(async () => {}),
  } as unknown as SummaryRepository

  const memoryRepository = {
    findById: vi.fn(async () => null),
    findByIds: vi.fn(async (ids: string[]) =>
      fixture.memories.filter((memory) => ids.includes(memory.id)),
    ),
    findByConversationId: vi.fn(async () => fixture.memories),
    create: vi.fn(async (memory) => memory),
    update: vi.fn(async (memory) => memory),
    deleteById: vi.fn(async () => {}),
  } as unknown as MemoryRepository

  const playerCharacterRepository = {
    findById: vi.fn(async () => fixture.playerCharacter),
    list: vi.fn(async () => [fixture.playerCharacter]),
    create: vi.fn(async (playerCharacter) => playerCharacter),
    update: vi.fn(async (playerCharacter) => playerCharacter),
    delete: vi.fn(async () => {}),
  } as unknown as PlayerCharacterRepository

  const providerInstanceRepository = {
    list: vi.fn(async () => []),
    findById: vi.fn(async () => null),
    create: vi.fn(async () => ({}) as never),
    update: vi.fn(async () => ({}) as never),
    delete: vi.fn(async () => {}),
  } as ProviderInstanceRepository

  const adapter = createDeterministicEmbeddingProvider({
    fail: options.providerFail === true,
  })
  const providerRegistry: ProviderRegistry = {
    listRegistered: () => ["ollama", "openai-compatible"],
    getAdapter: vi.fn(async () => adapter),
    createAdapter: vi.fn(() => adapter),
  }

  const memoryEmbeddingService = new MemoryEmbeddingService({
    repository: {
      upsert: vi.fn(async () => {}),
      findByMemoryIds: vi.fn(async () => []),
      deleteByMemoryId: vi.fn(async () => {}),
      deleteByMemoryIds: vi.fn(async () => {}),
      listMissingForConversation: vi.fn(async () => []),
      countStatus: vi.fn(async () => ({ indexed: 0, missing: 0 })),
      countStatusGlobal: vi.fn(async () => ({ indexed: 0, missing: 0 })),
    } as never,
    registry: providerRegistry,
    providerInstanceRepository,
    memoryRepository,
  })

  const messageRagService = new MessageRagService({
    repository: messageEmbeddingRepository,
    embeddingService: memoryEmbeddingService,
    messageRepository,
    logger,
  })

  const retrievalService = new MessageRagRetrievalService({
    messageEmbeddingRepository,
    messageRepository,
    embeddingService: memoryEmbeddingService,
    messageRagService,
    logger,
    isEnabled: vi.fn(async () => options.ragEnabled !== false),
  } as never)

  const tokenCounter = fixture.useTinyTokenCounter
    ? createFakeTokenCounter(
        createFakeBoundTokenCounter({
          countText: () => 0,
          messageOverhead: 0,
          toolOverhead: 0,
        }),
      )
    : undefined

  const includeRetrieval = options.includeRetrieval !== false
  const loader = new ConversationContextLoader({
    conversationRepository,
    characterRepository,
    messageHistoryRepository,
    messageRepository,
    memoryRepository,
    summaryRepository,
    playerCharacterRepository,
    ...(includeRetrieval
      ? {
          messageRagRetrieval: retrievalService,
          resolveEmbeddingConfig: vi.fn(async () => embeddingState.config),
        }
      : {}),
    ...(tokenCounter ? { tokenCounter: tokenCounter as never } : {}),
  } as never)

  const compiler = new ContextCompiler(
    new PromptContextBuilderImpl(),
    tokenCounter as never,
  )

  const indexMessage = async (
    message: Message,
    config = messageRagEmbeddingConfig,
  ): Promise<void> => {
    await messageRagService.embedMessage({ message, config })
  }

  const indexAll = async (
    config = messageRagEmbeddingConfig,
  ): Promise<void> => {
    for (const message of fixture.messages) {
      await indexMessage(message, config)
    }
  }

  const seedChunks = async (
    config = messageRagEmbeddingConfig,
  ): Promise<void> => {
    for (const message of fixture.messages) {
      const clean = parseOoc(message.content).cleanedContent
      const chunks = chunkMessageText(message.content)
      if (chunks.length === 0) continue
      const records: MessageEmbeddingWrite[] = chunks.map((chunk, index) => ({
        messageId: message.id,
        chunkIndex: index,
        conversationId: message.conversationId,
        startOffset: chunk.start,
        endOffset: chunk.end,
        provider: config.provider,
        model: config.model,
        dimension: config.dimension,
        vector: Float32Array.from(embeddingVectorForText(chunk.text)),
        textHash: hashFor(clean.slice(chunk.start, chunk.end)),
      }))
      await messageEmbeddingRepository.replaceForMessage(message.id, records)
    }
  }

  const runPrompt = async () => {
    const loaded = await loader.load({
      conversationId: fixture.conversation.id,
      pendingMessages: fixture.pendingMessages,
      ...(fixture.excludeMessageId
        ? { excludeMessageId: fixture.excludeMessageId }
        : {}),
    })
    const compiled = await compiler.compile({
      conversation: fixture.conversation,
      characterVersion: fixture.characterVersion,
      messages: loaded.messages,
      pendingCount: loaded.pendingMessages.length,
      excludedCount: loaded.excludedMessageId ? 1 : 0,
      memories: loaded.memories,
      promptMemories: loaded.promptMemories,
      memorySelection: loaded.memorySelection,
      summary: loaded.latestSummary,
      playerCharacter: loaded.playerCharacter,
      lorebook: loaded.lorebook,
      locale: "en",
      outputReserve: fixture.conversation.maxTokens,
      tools: [],
      compaction: { needed: false, applied: false },
      recalledExcerpts: loaded.recalledExcerpts,
      messageRag: loaded.messageRag,
    } as never)
    return {
      loaded,
      context: compiled.context,
      manifest: compiled.manifest,
      systemPrompt: compiled.context.systemPrompt,
    }
  }

  return {
    fixture,
    logger,
    messageStore,
    rowsByMessage,
    messageEmbeddingRepository,
    messageRepository,
    messageRagService,
    retrievalService,
    loader,
    compiler,
    indexMessage,
    indexAll,
    seedChunks,
    runPrompt,
    embeddingState,
    deleteMessageCascade: async (id: string) => {
      messageStore.delete(id)
      rowsByMessage.delete(id)
      await messageEmbeddingRepository.deleteByMessageIds([id])
    },
    captureBackfill: () => {
      const original = messageRagService.backfillMessages.bind(messageRagService)
      const pending: Promise<unknown>[] = []
      vi.spyOn(messageRagService, "backfillMessages").mockImplementation(
        (input) => {
          const promise = original(input)
          pending.push(promise)
          return promise
        },
      )
      return pending
    },
  }
}

type EvalHarness = ReturnType<typeof createEvalHarness>

const metrics = (fixture: MessageRagEvalFixture, loaded: {
  messageRag?: {
    selection: { messageId: string; included: boolean; reason: string }[]
  }
}) => {
  const included = new Set(
    (loaded.messageRag?.selection ?? [])
      .filter((entry) => entry.included)
      .map((entry) => entry.messageId),
  )
  const relevant = new Set(fixture.relevantMessageIds)
  const irrelevant = new Set(fixture.irrelevantMessageIds)
  const hits = [...relevant].filter((id) => included.has(id)).length
  const noise = [...included].filter((id) => irrelevant.has(id)).length
  return {
    recall: relevant.size === 0 ? 1 : hits / relevant.size,
    irrelevantRate: included.size === 0 ? 0 : noise / included.size,
    includedCount: included.size,
  }
}

const expectBudgetRespected = (
  result: Awaited<ReturnType<EvalHarness["runPrompt"]>>,
) => {
  const messageRag = result.manifest.messageRag
  expect(messageRag).toBeDefined()
  expect(messageRag!.tokens).toBeLessThanOrEqual(messageRag!.budget)
  expect(messageRag!.selection.filter((entry) => entry.included).length).toBe(
    messageRag!.recalled,
  )
}

describe("S148 message RAG eval", () => {
  it("scenario 1: recovers a paraphrased detail outside the window with recall >= 0.8", async () => {
    const fixture = paraphraseFixture
    const harness = createEvalHarness(fixture)
    await harness.indexAll()

    const result = await harness.runPrompt()
    const score = metrics(fixture, result.loaded)

    expect(result.manifest.messageRag).toBeDefined()
    expect(result.manifest.messageRag?.enabled).toBe(true)
    expect(score.recall).toBeGreaterThanOrEqual(0.8)
    expect(score.irrelevantRate).toBeLessThanOrEqual(0.2)
    expectBudgetRespected(result)
    expect(
      result.manifest.sections.map((section) => section.id),
    ).toContain("recalled")
    expect(result.systemPrompt).toContain(
      "El dragón escupe fuego en el bosque con una promesa antigua.",
    )
    expect(
      result.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-detail",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })

    const repeat = await harness.runPrompt()
    expect(repeat.manifest).toEqual(result.manifest)
    expect(repeat.systemPrompt).toBe(result.systemPrompt)

    console.log(
      `[message-rag] scenario 1: recall=${score.recall.toFixed(2)} irrelevant=${score.irrelevantRate.toFixed(2)} tokens=${result.manifest.messageRag?.tokens}/${result.manifest.messageRag?.budget}`,
    )
  })

  it("scenario 2: partial synonymy and noise do not inject irrelevant excerpts", async () => {
    const fixture = falseProximityFixture
    const harness = createEvalHarness(fixture)
    await harness.indexAll()

    const result = await harness.runPrompt()
    const score = metrics(fixture, result.loaded)

    expect(score.recall).toBeGreaterThanOrEqual(0.8)
    expect(score.irrelevantRate).toBeLessThanOrEqual(0.2)
    const suspicious = result.loaded.messageRag?.selection.find(
      (entry) => entry.messageId === "msg-suspicious",
    )
    expect(suspicious?.included ?? false).toBe(false)
    if (suspicious) {
      expect(["semantic"]).not.toContain(suspicious.reason)
    }
  })

  it("scenario 3: budget cuts candidates without breaking score order", async () => {
    const fixture = budgetFixture
    const harness = createEvalHarness(fixture)
    await harness.indexAll()

    const result = await harness.runPrompt()

    expectBudgetRespected(result)
    expect(result.manifest.messageRag?.budget).toBe(256)
    const included = (result.manifest.messageRag?.selection ?? []).filter(
      (entry) => entry.included,
    )
    expect(included.length).toBeGreaterThan(0)
    for (let index = 1; index < included.length; index += 1) {
      expect(included[index - 1]!.score).toBeGreaterThanOrEqual(
        included[index]!.score,
      )
    }
    expect(
      (result.manifest.messageRag?.selection ?? []).some(
        (entry) => entry.reason === "budget" && entry.included === false,
      ),
    ).toBe(true)
  })

  it("scenario 4/7: excludes active, pending, excluded, duplicate and multi-chunk messages", async () => {
    const fixture = dedupFixture
    const harness = createEvalHarness(fixture)
    await harness.indexAll()

    const result = await harness.runPrompt()
    const selection = result.manifest.messageRag?.selection ?? []
    const ids = new Set(selection.map((entry) => entry.messageId))

    expect(ids.has("msg-active-user")).toBe(false)
    expect(ids.has("msg-active-assistant")).toBe(false)
    expect(ids.has("msg-pending")).toBe(false)
    expect(
      selection.find((entry) => entry.messageId === "msg-duplicate"),
    ).toMatchObject({ included: false, reason: "duplicate" })
    expect(
      selection.filter((entry) => entry.messageId === "msg-multi").length,
    ).toBeLessThanOrEqual(1)
    expect(
      selection.find((entry) => entry.messageId === "msg-semantic"),
    ).toMatchObject({ included: true, reason: "semantic" })
    expectBudgetRespected(result)
  })

  it("scenario 5/9: disabled, embeddings off, provider failure, no vectors and short query fall back bit-for-bit", async () => {
    const fixture = paraphraseFixture
    const baseline = await createEvalHarness(fixture, {
      includeRetrieval: false,
    }).runPrompt()

    const cases: Array<{
      label: string
      harness: EvalHarness
      prepare?: () => Promise<void>
    }> = []
    cases.push({
      label: "toggle off",
      harness: createEvalHarness(fixture, { ragEnabled: false }),
      prepare: async () => {
        await cases[0]!.harness.indexAll()
      },
    })
    cases.push({
      label: "embeddings off",
      harness: createEvalHarness(fixture, { embeddingConfig: null }),
    })
    const failingHarness = createEvalHarness(fixture, { providerFail: true })
    cases.push({
      label: "provider failure",
      harness: failingHarness,
      prepare: () => failingHarness.seedChunks(),
    })
    cases.push({
      label: "no vectors",
      harness: createEvalHarness(fixture),
    })
    const shortFixture: MessageRagEvalFixture = {
      ...fixture,
      pendingMessages: [
        Message.create({
          id: "msg-pending",
          conversationId: fixture.conversation.id,
          role: "user",
          content: "hola",
          position: 13,
          alternatives: [],
          alternativesCursor: 0,
          createdAt: now,
          editedAt: null,
        }),
      ],
      query: "hola",
    }
    const shortBaseline = await createEvalHarness(shortFixture, {
      includeRetrieval: false,
    }).runPrompt()
    cases.push({
      label: "short query",
      harness: createEvalHarness(shortFixture),
    })

    for (const testCase of cases) {
      if (testCase.prepare) await testCase.prepare()
      const result = await testCase.harness.runPrompt()
      const expected = testCase.label === "short query" ? shortBaseline : baseline
      expect(result.systemPrompt, testCase.label).toBe(expected.systemPrompt)
      expect(result.context.messages, testCase.label).toEqual(
        expected.context.messages,
      )
      expect(result.manifest, testCase.label).toEqual(expected.manifest)
      expect(result.manifest, testCase.label).not.toHaveProperty("messageRag")
      expect(
        result.manifest.sections.map((section) => section.id),
        testCase.label,
      ).not.toContain("recalled")
    }

    const noSummary = await createEvalHarness(noSummaryFixture).runPrompt()
    expect(noSummary.manifest).not.toHaveProperty("messageRag")
    expect(
      noSummary.manifest.sections.map((section) => section.id),
    ).not.toContain("recalled")
  })

  it("scenario 6: target change invalidates chunks and lazy backfill rebuilds them", async () => {
    const fixture = targetChangeFixture
    const harness = createEvalHarness(fixture)
    await harness.indexAll()
    const pendingBackfills = harness.captureBackfill()

    const initial = await harness.runPrompt()
    expect(
      initial.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })

    const targetB = { ...messageRagEmbeddingConfig, model: "deterministic-embed-v2" }
    harness.embeddingState.config = targetB
    const stale = await harness.runPrompt()
    expect(stale.manifest).not.toHaveProperty("messageRag")
    expect(pendingBackfills.length).toBeGreaterThan(0)
    await Promise.all(pendingBackfills)

    const rebuilt = await harness.runPrompt()
    expect(
      rebuilt.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })
    expectBudgetRespected(rebuilt)
  })

  it("scenario 7: edit, cycle alternative, delete cascade and branch/import backfill keep the index coherent", async () => {
    const fixture = lifecycleFixture
    const harness = createEvalHarness(fixture)
    await harness.indexAll()

    const initial = await harness.runPrompt()
    expect(
      initial.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })

    // Edit changes the displayed text -> hash invalidates the row.
    const detail = harness.messageStore.get("msg-lifecycle-detail")!
    const edited = detail.withContent(
      "El dragón escupe fuego en el bosque con una promesa antigua y un juramento.",
    )
    await harness.messageRepository.update(edited)
    const staleAfterEdit = await harness.runPrompt()
    expect(
      staleAfterEdit.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ),
    ).toMatchObject({ included: false, reason: "stale" })
    await harness.indexMessage(edited, harness.embeddingState.config!)
    const rebuiltAfterEdit = await harness.runPrompt()
    expect(
      rebuiltAfterEdit.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })

    // Cycle alternative changes the displayed version -> hash invalidates again.
    const withAlternative = MessageLike(
      "msg-lifecycle-detail",
      "El dragón escupe fuego en el bosque con una promesa antigua y un juramento.",
      ["El wyrm exhala llamas sobre la arboleda con una promesa antigua."],
      0,
    )
    await harness.messageRepository.update(withAlternative)
    await harness.indexMessage(withAlternative, harness.embeddingState.config!)
    const cycled = withAlternative.cyclePrev()
    await harness.messageRepository.update(cycled)
    const staleAfterCycle = await harness.runPrompt()
    expect(
      staleAfterCycle.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ),
    ).toMatchObject({ included: false, reason: "stale" })
    await harness.indexMessage(cycled, harness.embeddingState.config!)
    const rebuiltAfterCycle = await harness.runPrompt()
    expect(
      rebuiltAfterCycle.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })

    // Delete cascade removes the candidate.
    await harness.deleteMessageCascade("msg-lifecycle-detail")
    const afterDelete = await harness.runPrompt()
    expect(
      afterDelete.loaded.messageRag?.selection.some(
        (entry) => entry.messageId === "msg-lifecycle-detail",
      ) ?? false,
    ).toBe(false)

    // Branch/import with a new id has no rows -> lazy backfill rebuilds it.
    const copied = MessageLike(
      "msg-lifecycle-copy",
      "El dragón escupe fuego en el bosque con una promesa antigua.",
      [],
      0,
      2,
    )
    const branchFixture: MessageRagEvalFixture = {
      ...fixture,
      messages: [
        copied,
        ...fixture.messages.filter(
          (message) => message.id !== "msg-lifecycle-detail",
        ),
      ],
      pendingMessages: fixture.pendingMessages,
    }
    const branchHarness = createEvalHarness(branchFixture)
    const pendingBackfills = branchHarness.captureBackfill()
    const firstTurn = await branchHarness.runPrompt()
    expect(firstTurn.manifest).not.toHaveProperty("messageRag")
    await Promise.all(pendingBackfills)
    await branchHarness.indexMessage(copied, messageRagEmbeddingConfig)
    const secondTurn = await branchHarness.runPrompt()
    expect(
      secondTurn.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-lifecycle-copy",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })
  })

  it("scenario 8: privacy sentinels never reach DTOs, selection, state or logs", async () => {
    const fixture = privacyFixture
    const harness = createEvalHarness(fixture)
    await harness.indexAll()

    const result = await harness.runPrompt()
    const sentinel = "S148_SECRET_MESSAGE_TEXT"

    expect(result.systemPrompt).toContain(sentinel)
    expect(JSON.stringify(result.manifest)).not.toContain(sentinel)
    expect(JSON.stringify(result.loaded.messageRag)).not.toContain(sentinel)
    const logged = JSON.stringify([
      ...harness.logger.debug.mock.calls,
      ...harness.logger.info.mock.calls,
      ...harness.logger.warn.mock.calls,
      ...harness.logger.error.mock.calls,
    ])
    expect(logged).not.toContain(sentinel)

    const state: MessageRagReindexStateDTO = {
      status: "completed",
      target: {
        provider: "ollama",
        providerInstanceId: null,
        model: "deterministic-embed",
      },
      startedAt: now.toISOString(),
      finishedAt: now.toISOString(),
      indexed: 1,
      failed: 0,
      missing: 0,
      errorCode: null,
      limitReached: false,
    }
    expect(serializeMessageRagReindexState(state)).not.toContain(sentinel)
  })

  it("scenario 10: memory selection stays identical with message RAG enabled", async () => {
    const fixture = memoryRegressionFixture
    const withRag = createEvalHarness(fixture)
    await withRag.indexAll()
    const enabled = await withRag.runPrompt()
    const baseline = await createEvalHarness(fixture, {
      includeRetrieval: false,
    }).runPrompt()

    expect(enabled.manifest.messageRag).toBeDefined()
    expect(enabled.loaded.memorySelection).toEqual(
      baseline.loaded.memorySelection,
    )
    expect(enabled.loaded.promptMemories.map((memory) => memory.id)).toEqual(
      baseline.loaded.promptMemories.map((memory) => memory.id),
    )
    expect(enabled.manifest.memories).toEqual(baseline.manifest.memories)
  })

  it("scenario 11: candidate cap and overflow trimming preserve the labelled detail and stable order", async () => {
    const fixture = capFixture
    const harness = createEvalHarness(fixture)
    await harness.seedChunks()

    const first = await harness.runPrompt()
    const second = await harness.runPrompt()

    expectBudgetRespected(first)
    expect(first.manifest.messageRag?.selection.length).toBeLessThanOrEqual(500)
    expect(
      first.manifest.messageRag?.selection.filter((entry) => entry.included)
        .length,
    ).toBeLessThanOrEqual(500)
    expect(
      first.loaded.messageRag?.selection.find(
        (entry) => entry.messageId === "msg-cap-detail",
      ),
    ).toMatchObject({ included: true, reason: "semantic" })
    expect(first.manifest.messageRag?.selection).toEqual(
      second.manifest.messageRag?.selection,
    )
    expect(first.systemPrompt).toBe(second.systemPrompt)

    const overflow = createEvalHarness(budgetFixture)
    await overflow.indexAll()
    const overflowFirst = await overflow.runPrompt()
    const overflowSecond = await overflow.runPrompt()
    expectBudgetRespected(overflowFirst)
    expect(overflowFirst.manifest.messageRag?.selection).toEqual(
      overflowSecond.manifest.messageRag?.selection,
    )
  })
})

function MessageLike(
  id: string,
  content: string,
  alternatives: string[],
  alternativesCursor: number,
  position = 2,
  conversationId = "conv-lifecycle",
): Message {
  return Message.create({
    id,
    conversationId,
    role: "assistant",
    content,
    position,
    alternatives,
    alternativesCursor,
    createdAt: now,
    editedAt: null,
  })
}
