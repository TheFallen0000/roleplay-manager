import { describe, it, expect, vi } from "vitest"

import { RegenerateReplyUseCase } from "./regenerate-reply.use-case"
import type { RegenerateReplyDeps } from "./regenerate-reply.use-case"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type {
  MessageHistoryRepository,
  MessageRepository,
} from "../../../domain/ports/message.repository"
import { buildMessageHistoryRepository } from "../../../test-utils/message-history"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { PromptContextBuilder } from "../../../domain/ports/prompt-context-builder"
import type { PlayerCharacterRepository } from "../../../domain/ports/player-character.repository"
import type { ProviderRegistry } from "../../../domain/ports/provider.port"
import type { Logger } from "../../../domain/ports/logger.port"
import type { GetDefaultProviderUseCase } from "../provider/get-default-provider.use-case"
import { Conversation } from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import { Character } from "../../../domain/entities/character.entity"
import { CharacterVersion } from "../../../domain/entities/character-version.entity"
import type { StreamChunk } from "../../../domain/value-objects/prompt-context"
import type { ProviderId } from "@workspace/shared/types/provider"
import type { MemoryChangeProposalRepository } from "../../../domain/ports/memory-change-proposal.repository"
import type { ApplyAllMemoryChangesUseCase } from "../memory/apply-all-memory-changes.use-case"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { TokenCalibrationPort } from "../../../domain/ports/token-calibration.port"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import type { ContextCompactionService } from "../../services/context-compaction.service"
import type { ChatEngine } from "../../services/chat-engine.service"
import type { GenerateConversationTitleUseCase } from "./generate-conversation-title.use-case"
import {
  buildRealChatEngine,
  buildUsageChatEngine,
  makeStubChatEngine,
} from "../../../test-utils/chat-engine-usage-harness"
import { FakeTokenCalibrationPort } from "../../../test-utils/tokenizer"

const playerCharacterRepository = {
  findById: async () => null,
  list: async () => [],
  create: async (pc: unknown) => pc,
  update: async (pc: unknown) => pc,
  delete: async () => {},
} as unknown as PlayerCharacterRepository

const now = new Date()

const baseConversation = Conversation.create({
  id: "conv-1",
  versionId: "ver-1",
  title: "Test",
  titleSource: null,
  provider: "ollama" as ProviderId,
  providerInstanceId: null,
  model: "llama3",
  recentMessageCount: 10,
  summaryFrequency: 20,
  temperature: 0.7,
  maxTokens: 512,
  topP: 1,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stopSequences: [],
  memoryProposalMode: "manual",
  createdAt: now,
  updatedAt: now,
})

const baseCharacter = Character.create({
  id: "char-1",
  name: "Alice",
  createdAt: now,
  updatedAt: now,
})

const baseVersion = CharacterVersion.create({
  id: "ver-1",
  characterId: "char-1",
  name: "Alice",
  subtitle: null,
  profileImageAssetId: null,
  description: "A character",
  instructions: null,
  greeting: "Hello",
  versionNumber: 1,
  createdAt: now,
  cards: [],
})

const baseAssistantMsg = Message.create({
  id: "msg-1",
  conversationId: "conv-1",
  role: "assistant",
  content: "old answer",
  position: 1,
  alternatives: [],
  alternativesCursor: 0,
  createdAt: now,
  editedAt: null,
})

function buildConversationRepo(): ConversationRepository {
  return {
    findById: async () => baseConversation,
    listByCharacterId: async () => [],
    listByCharacterIds: async () => [],
    existsByAssetId: async () => false,
    list: async () => [],
    create: async () => baseConversation,
    update: async () => baseConversation,
    updateSettings: async () => baseConversation,
    clearProviderInstanceId: vi.fn(),
  }
}

function buildMessageRepo(): MessageRepository {
  return {
    create: async (m) => m,
    findByConversationId: async () => [baseAssistantMsg],
    findById: async (id) =>
      id === "msg-1" ? baseAssistantMsg : null,
    findLastByConversationId: async () => baseAssistantMsg,
    update: async (m) => m,
    deleteById: async () => {},
    deleteAfterPosition: async () => {},
    clearAlternatives: async () => {},
    findByIds: async () => [],
  }
}

function buildCharacterRepo(): CharacterRepository {
  return {
    findById: async () => ({ character: baseCharacter, currentVersion: baseVersion }),
    findVersionById: async () => baseVersion,
    findVersionsByCharacterId: async () => [baseVersion],
    findMaxVersionNumber: async () => 1,
    saveVersion: async (v) => v,
    updateProfileImageAssetId: async () => {},
    createWithFirstVersion: async () => ({ character: baseCharacter, version: baseVersion }),
    list: async () => [],
    update: async () => baseCharacter,
    delete: async () => {},
  }
}

function buildPromptContextBuilder(): PromptContextBuilder {
  return {
    build: async () => ({
      systemPrompt: "Eres un personaje.",
      messages: [{ role: "user", content: "Hola" }],
    }),
    buildWithSections: async () => ({
      context: {
        systemPrompt: "Eres un personaje.",
        messages: [{ role: "user", content: "Hola" }],
      },
      sections: [],
    }),
  }
}

function buildLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(function (this: Logger) {
      return this
    }),
  }
}

function buildDefaultProvider(): GetDefaultProviderUseCase {
  return {
    execute: async () => ({
      provider: "ollama" as ProviderId,
      providerInstanceId: null,
      model: "llama3",
    }),
  } as unknown as GetDefaultProviderUseCase
}

const providerInstanceRepository: ProviderInstanceRepository = {
  findById: async () => null,
  list: async () => [],
  create: async () => ({} as any),
  update: async () => ({} as any),
  delete: async () => {},
}

function buildMemoryRepo(): MemoryRepository {
  return {
    findById: async () => null,
    findByIds: async () => [],
    findByConversationId: async () => [],
    create: async (m) => m,
    update: async (m) => m,
    deleteById: async () => {},
  } as MemoryRepository
}

const buildSummaryRepo = (): SummaryRepository => ({
  findById: async () => null,
  findByConversationId: async () => [],
  findLatestByConversationId: async () => null,
  create: async (s) => s,
  update: async (s) => s,
  deleteById: async () => {},
  deleteByIds: async () => {},
})

const buildContextCompaction = (): ContextCompactionService =>
  ({
    needsCompaction: async () => false,
    compact: async () => ({
      ok: true,
      messages: [],
      summary: null,
      compacted: false,
      summaryGenerated: null,
      warning: null,
    }),
  }) as unknown as ContextCompactionService

const buildGenerateConversationTitle = (): GenerateConversationTitleUseCase =>
  ({ execute: vi.fn() }) as unknown as GenerateConversationTitleUseCase

describe("RegenerateReplyUseCase - tool calls", () => {
  it("extrae propuestas desde tool calls", async () => {
    const savedProposals: any[] = []

    const proposalRepo: MemoryChangeProposalRepository = {
      create: async (p: any) => p,
      createMany: async (entities: any[]) => {
        entities.forEach((e) => savedProposals.push(e))
      },
      findById: async () => null,
      findPendingByConversationId: async () => savedProposals,
      findByConversationId: async () => [],
      update: async (p: any) => p,
      markProcessed: async () => {},
      discardPendingByConversationId: async () => {},
    }

    const providerWithToolCalls: ProviderRegistry = {
      listRegistered: () => ["ollama"],
      createAdapter: vi.fn(),
      getAdapter: async () => ({
        validateConnection: async () => "available" as const,
        listModels: async () => ({ models: [], manualEntryRequired: false }),
        generateStreaming: function (): AsyncIterable<StreamChunk> {
          return {
            [Symbol.asyncIterator]: () => {
              const chunks: StreamChunk[] = [
                {
                  toolCalls: [
                    {
                      index: 0,
                      id: "c1",
                      functionName: "propose_memory_changes",
                      argumentsDelta: '{"operation":"CREATE","actor":"Bob","title":"T","description":"D","priority":4}',
                    },
                  ],
                },
                { content: "Regenerado" },
              ]
              let i = 0
              return {
                next: async () => {
                  if (i < chunks.length) {
                    return { value: chunks[i++], done: false } as const
                  }
                  return { value: undefined, done: true } as const
                },
              }
            },
          }
        },
      }),
    }

    const applyAll = {
      execute: async () => [],
    } as unknown as ApplyAllMemoryChangesUseCase

    const useCase = buildRegenerateReplyUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => [baseAssistantMsg]),
      buildCharacterRepo(),
      buildMemoryRepo(),
      proposalRepo,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      providerWithToolCalls,
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAll,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
    )

    for await (const _ of useCase.execute({
      conversationId: "conv-1",
      messageId: "msg-1",
    })) {
      // consume
    }

    expect(savedProposals).toHaveLength(1)
    expect(savedProposals[0].operation).toBe("CREATE")
    expect(savedProposals[0].actor).toBe("Bob")
  })

  it("excluye el mensaje regenerado del contexto enviado al modelo", async () => {
    const sentMessages: Message[] = []
    const capturingPromptBuilder: PromptContextBuilder = {
      build: async (params) => {
        sentMessages.push(...params.messages)
        return { systemPrompt: "", messages: [] }
      },
      buildWithSections: async (params) => {
        sentMessages.push(...params.messages)
        return { context: { systemPrompt: "", messages: [] }, sections: [] }
      },
    }

    const userMsg = Message.create({
      id: "user-1",
      conversationId: "conv-1",
      role: "user",
      content: "Hola",
      position: 0,
      alternatives: [],
      alternativesCursor: 0,
      createdAt: now,
      editedAt: null,
    })

    const multiMsgRepo: MessageRepository = {
      ...buildMessageRepo(),
      findByConversationId: async () => [userMsg, baseAssistantMsg],
    }

    const providerEmpty: ProviderRegistry = {
      listRegistered: () => ["ollama"],
      createAdapter: vi.fn(),
      getAdapter: async () => ({
        validateConnection: async () => "available" as const,
        listModels: async () => ({ models: [], manualEntryRequired: false }),
        generateStreaming: function (): AsyncIterable<StreamChunk> {
          return {
            [Symbol.asyncIterator]: () => {
              const chunks: StreamChunk[] = [
                { content: "Nueva respuesta" },
                { content: " extendida" },
              ]
              let i = 0
              return {
                next: async () => {
                  if (i < chunks.length) {
                    return { value: chunks[i++], done: false } as const
                  }
                  return { value: undefined, done: true } as const
                },
              }
            },
          }
        },
      }),
    }

    const useCase = buildRegenerateReplyUseCaseWithEngine(
      buildConversationRepo(),
      multiMsgRepo,
      buildMessageHistoryRepository(() => [userMsg, baseAssistantMsg]),
      buildCharacterRepo(),
      buildMemoryRepo(),
      { create: async (p: any) => p, createMany: async () => {}, findById: async () => null, findPendingByConversationId: async () => [], findByConversationId: async () => [], update: async (p: any) => p, markProcessed: async () => {}, discardPendingByConversationId: async () => {} } as unknown as MemoryChangeProposalRepository,
      capturingPromptBuilder,
      playerCharacterRepository,
      providerEmpty,
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      { execute: async () => [] } as unknown as ApplyAllMemoryChangesUseCase,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
    )

    for await (const _ of useCase.execute({
      conversationId: "conv-1",
      messageId: "msg-1",
    })) {
      // consume
    }

    expect(sentMessages).toHaveLength(1)
    expect(sentMessages[0].id).toBe("user-1")
    expect(sentMessages[0].id).not.toBe("msg-1")
  })
})

describe("RegenerateReplyUseCase — S139 calibration", () => {
  it("S139-CAL-2: records the observed usage and emits it on the done event", async () => {
    const calibration = new FakeTokenCalibrationPort()
    const chatEngine = buildUsageChatEngine({
      calibration,
      promptTokens: 120,
      completionTokens: 80,
      estimatedPromptTokens: 160,
      rawEstimatedPromptTokens: 100,
    })
    const proposalRepo: MemoryChangeProposalRepository = {
      create: async (p: any) => p,
      createMany: async () => {},
      findById: async () => null,
      findPendingByConversationId: async () => [],
      findByConversationId: async () => [],
      update: async (p: any) => p,
      markProcessed: async () => {},
      discardPendingByConversationId: async () => {},
    }
    const useCase = buildRegenerateReplyUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => [baseAssistantMsg]),
      buildCharacterRepo(),
      buildMemoryRepo(),
      proposalRepo,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      {} as ProviderRegistry,
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      { execute: async () => [] } as unknown as ApplyAllMemoryChangesUseCase,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      chatEngine,
      calibration as never,
    )

    const events: Array<Record<string, unknown>> = []
    for await (const event of useCase.execute({
      conversationId: "conv-1",
      messageId: "msg-1",
    })) {
      events.push(event as unknown as Record<string, unknown>)
    }

    expect(calibration.records).toHaveLength(1)
    expect(calibration.records[0].observedPromptTokens).toBe(120)
    // S140-N9: the denominator is the raw estimate, not the calibrated one.
    expect(calibration.records[0].estimatedPromptTokens).toBe(100)
    expect(calibration.records[0].key).toContain("conv-1")
    expect(calibration.records[0].key).toContain("ollama")
    expect(calibration.records[0].key).toContain("llama3")

    const done = events.find((event) => event.type === "done")
    expect(done?.usage).toMatchObject({
      promptTokens: 120,
      completionTokens: 80,
    })
  })
})

/**
 * S140-N2 / S141: the use case only receives its real deps. The full wiring is
 * still needed to build the real `ChatEngine`, so the helper keeps the
 * positional signature and every call site stays unchanged.
 */
function buildRegenerateReplyUseCaseWithEngine(
  ...args: [
    ConversationRepository,
    MessageRepository,
    MessageHistoryRepository,
    CharacterRepository,
    MemoryRepository,
    MemoryChangeProposalRepository,
    PromptContextBuilder,
    PlayerCharacterRepository,
    ProviderRegistry,
    Logger,
    GetDefaultProviderUseCase,
    ProviderInstanceRepository,
    ApplyAllMemoryChangesUseCase,
    SummaryRepository,
    ContextCompactionService,
    GenerateConversationTitleUseCase,
    chatEngine?: ChatEngine,
    tokenCalibration?: TokenCalibrationPort,
  ]
): RegenerateReplyUseCase {
  const [
    conversationRepository,
    messageRepository,
    messageHistoryRepository,
    characterRepository,
    memoryRepository,
    memoryChangeProposalRepository,
    promptContextBuilder,
    playerCharacterRepository,
    providerRegistry,
    logger,
    getDefaultProvider,
    providerInstanceRepository,
    applyAllMemoryChanges,
    summaryRepository,
    contextCompaction,
    generateConversationTitle,
    chatEngine,
    tokenCalibration,
  ] = args

  const engine =
    chatEngine ??
    buildRealChatEngine({
      conversationRepository,
      messageRepository,
      messageHistoryRepository,
      characterRepository,
      memoryRepository,
      memoryChangeProposalRepository,
      summaryRepository,
      playerCharacterRepository,
      promptContextBuilder,
      contextCompaction,
      providerRegistry,
      providerInstanceRepository,
      getDefaultProvider,
      applyAllMemoryChanges,
      generateConversationTitle,
      logger,
    })

  return new RegenerateReplyUseCase({
    conversationRepository,
    messageRepository,
    chatEngine: engine,
    tokenCalibration,
  })
}

/**
 * S141-T1/T3/T4: `RegenerateReplyDeps` is exported, `tokenCalibration` is
 * optional (the literal omits it) and dead deps are rejected.
 */
function assertRegenerateReplyDepsContract(): void {
  const deps = {
    conversationRepository: buildConversationRepo(),
    messageRepository: buildMessageRepo(),
    chatEngine: makeStubChatEngine(),
  } satisfies RegenerateReplyDeps

  void new RegenerateReplyUseCase(deps)

  const characterRepository = buildCharacterRepo()
  // @ts-expect-error S141-T4: characterRepository is not part of RegenerateReplyDeps
  const deadDeps: RegenerateReplyDeps = { ...deps, characterRepository }
  void deadDeps
}

function regenerateReplyUseCaseWithoutChatEngine(): RegenerateReplyUseCase {
  // @ts-expect-error S141-T2: chatEngine is required in RegenerateReplyDeps
  return new RegenerateReplyUseCase({
    conversationRepository: buildConversationRepo(),
    messageRepository: buildMessageRepo(),
  })
}

// Keep the type-only helpers referenced so lint does not flag them as dead code.
void assertRegenerateReplyDepsContract
void regenerateReplyUseCaseWithoutChatEngine

describe("S148 RegenerateReplyUseCase eager message RAG indexing", () => {
  it("EAG1: updates the regenerated message before fire-and-forget indexing and never awaits it", async () => {
    const order: string[] = []
    const pending = new Promise<void>(() => {})
    const messageRepository = {
      ...buildMessageRepo(),
      update: vi.fn(async (message: Message) => {
        order.push(`save:${message.role}`)
        return message
      }),
    } as unknown as MessageRepository
    const onMessageChanged = vi.fn((message: Message) => {
      order.push(`index:${message.role}`)
      return pending as unknown as void
    })
    const chatEngine = {
      async *prepareContext() {
        yield* [] as never[]
        return {
          ok: true as const,
          context: { systemPrompt: "System prompt", messages: [] },
          manifest: {} as never,
          characterVersion: baseVersion,
          memories: [],
          compactionSummary: null,
          outputTokens: 512,
        }
      },
      async *streamReply() {
        yield* [] as never[]
        return { ok: true as const, content: "regenerated answer", proposals: [] }
      },
      applyMemoryProposals: async () => {},
      refreshTitle: async () => null,
    } as unknown as ChatEngine
    const useCase = new RegenerateReplyUseCase({
      conversationRepository: buildConversationRepo(),
      messageRepository,
      chatEngine,
      onMessageChanged,
    } as never)

    const generator = useCase.execute({
      conversationId: "conv-1",
      messageId: "msg-1",
    })
    const events: unknown[] = []
    let step = await generator.next()
    while (!step.done) {
      events.push(step.value)
      step = await generator.next()
    }

    expect(events.some((event) => (event as { type: string }).type === "done")).toBe(
      true,
    )
    expect(onMessageChanged).toHaveBeenCalledTimes(1)
    expect(onMessageChanged.mock.calls[0]?.[0]).toMatchObject({
      id: "msg-1",
      role: "assistant",
      content: "regenerated answer",
    })
    expect(order).toEqual(["save:assistant", "index:assistant"])
  })
})
