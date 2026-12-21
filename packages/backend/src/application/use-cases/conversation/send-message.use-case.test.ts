import { describe, it, expect, beforeAll, vi } from "vitest"

import { SendMessageUseCase } from "./send-message.use-case"
import type { SendMessageDeps } from "./send-message.use-case"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type {
  MessageHistoryRepository,
  MessageRepository,
} from "../../../domain/ports/message.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { TokenCalibrationPort } from "../../../domain/ports/token-calibration.port"
import { buildMessageHistoryRepository } from "../../../test-utils/message-history"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { PromptContextBuilder } from "../../../domain/ports/prompt-context-builder"
import type { ProviderRegistry } from "../../../domain/ports/provider.port"
import type { Logger } from "../../../domain/ports/logger.port"
import type { GetDefaultProviderUseCase } from "../provider/get-default-provider.use-case"
import { Conversation } from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import { Character } from "../../../domain/entities/character.entity"
import { CharacterVersion } from "../../../domain/entities/character-version.entity"
import type { PromptContext, StreamChunk } from "../../../domain/value-objects/prompt-context"
import type { ProviderId } from "@workspace/shared/types/provider"
import type { MemoryChangeProposalRepository } from "../../../domain/ports/memory-change-proposal.repository"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import type { ContextCompactionService } from "../../services/context-compaction.service"
import type { ChatEngine } from "../../services/chat-engine.service"
import type { GenerateConversationTitleUseCase } from "./generate-conversation-title.use-case"
import type { PlayerCharacterRepository } from "../../../domain/ports/player-character.repository"
import {
  buildRealChatEngine,
  buildUsageChatEngine,
  makeStubChatEngine,
} from "../../../test-utils/chat-engine-usage-harness"
import { FakeTokenCalibrationPort } from "../../../test-utils/tokenizer"

const now = new Date()

const character = Character.create({ id: "char-1", name: "Test", createdAt: now, updatedAt: now })
const version = CharacterVersion.create({
  id: "ver-1",
  characterId: "char-1",
  name: "Test",
  subtitle: null,
  profileImageAssetId: null,
  description: "A test character",
  instructions: null,
  greeting: "Hello!",
  versionNumber: 1,
  createdAt: now,
  cards: [],
})

const activeConversation = Conversation.create({
  id: "conv-1",
  versionId: "ver-1",
  title: null,
  titleSource: null,
  model: null,
  provider: "ollama",
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  temperature: 0.7,
  maxTokens: 2048,
  topP: 0.9,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stopSequences: [],
  memoryProposalMode: "auto",
  createdAt: now,
  updatedAt: now,
})

const summaryConversation = Conversation.create({
  id: "conv-summary",
  versionId: "ver-1",
  title: "Old title",
  titleSource: "auto",
  model: null,
  provider: "ollama",
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 1,
  temperature: 0.7,
  maxTokens: 2048,
  topP: 0.9,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stopSequences: [],
  memoryProposalMode: "auto",
  createdAt: now,
  updatedAt: now,
})

const manualDecayConversation = Conversation.create({
  id: "conv-manual-decay",
  versionId: "ver-1",
  title: null,
  titleSource: null,
  model: null,
  provider: "ollama",
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  temperature: 0.7,
  maxTokens: 2048,
  topP: 0.9,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stopSequences: [],
  memoryProposalMode: "auto",
  memoryDecayMode: "manual",
  createdAt: now,
  updatedAt: now,
})

const offDecayConversation = Conversation.create({
  id: "conv-off-decay",
  versionId: "ver-1",
  title: null,
  titleSource: null,
  model: null,
  provider: "ollama",
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  temperature: 0.7,
  maxTokens: 2048,
  topP: 0.9,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stopSequences: [],
  memoryProposalMode: "auto",
  memoryDecayMode: "off",
  createdAt: now,
  updatedAt: now,
})

const existingMessages = [
  Message.create({
    id: "msg-0",
    conversationId: "conv-1",
    role: "assistant",
    content: "Hello!",
    position: 0,
    alternatives: [],
    alternativesCursor: 0,
    createdAt: now,
    editedAt: null,
  }),
]

const buildConversationRepo = (): ConversationRepository => ({
  create: async () => activeConversation,
  findById: async (id) => {
    if (id === "conv-1") return activeConversation
    return null
  },
  listByCharacterId: async () => [],
  listByCharacterIds: async () => [],
  existsByAssetId: async () => false,
  list: async () => [],
  update: async (c) => c,
  updateSettings: vi.fn(async (_id: string, _settings: any) => activeConversation),
  clearProviderInstanceId: vi.fn(),
})

const buildConversationRepoFor = (conversation: Conversation): ConversationRepository => ({
  create: async () => conversation,
  findById: async (id) => (id === conversation.id ? conversation : null),
  listByCharacterId: async () => [],
  listByCharacterIds: async () => [],
  existsByAssetId: async () => false,
  list: async () => [],
  update: async (c) => c,
  updateSettings: vi.fn(async (_id: string, _settings: any) => conversation),
  clearProviderInstanceId: vi.fn(),
})

const buildMessageRepo = (): MessageRepository => ({
  create: async (m) => m,
  findByConversationId: async () => existingMessages,
  findById: async () => null,
  findLastByConversationId: async () => null,
  update: async (m) => m,
  deleteById: async () => {},
  deleteAfterPosition: async () => {},
  clearAlternatives: async () => {},
    findByIds: async () => [],
})

const buildCharacterRepo = (): CharacterRepository => ({
  createWithFirstVersion: async () => ({ character, version }),
  findById: async () => ({ character, currentVersion: version }),
  list: async () => [],
  update: async (c) => c,
  delete: async () => {},
  findVersionById: async () => version,
  findVersionsByCharacterId: async () => [],
  findMaxVersionNumber: async () => 0,
  saveVersion: async (v) => v,
  updateProfileImageAssetId: async () => {},
})

const playerCharacterRepository = {
  findById: async () => null,
  list: async () => [],
  create: async (pc: unknown) => pc,
  update: async (pc: unknown) => pc,
  delete: async () => {},
} as unknown as PlayerCharacterRepository

const buildPromptContextBuilder = (): PromptContextBuilder => ({
  build: async () => ({
    systemPrompt: "Eres Test.",
    messages: [],
  }),
  buildWithSections: async () => ({
    context: { systemPrompt: "Eres Test.", messages: [] },
    sections: [],
  }),
})

let _providerCount = 0

const buildProviderRegistry = (shouldFail = false): ProviderRegistry => ({
  listRegistered: () => ["ollama"],
  createAdapter: vi.fn(),
  getAdapter: async (_id: ProviderId) => {
    _providerCount++
    if (shouldFail) return null
    return {
      validateConnection: async () => "available",
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      generateStreaming: function (
        _context: PromptContext,
        _options?: { model?: string },
      ): AsyncIterable<StreamChunk> {
        return {
          [Symbol.asyncIterator]: () => {
            const chunks = ["Hello ", "from ", "the ", "AI!"]
            let i = 0
            return {
              next: async () => {
                if (i < chunks.length) {
                  return { value: { content: chunks[i++] }, done: false }
                }
                return { value: undefined, done: true }
              },
            }
          },
        }
      },
    }
  },
})

const providerInstanceRepository = {
  findById: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}

const buildDefaultProvider = (
  provider: string | null = "ollama",
  model: string | null = null,
): GetDefaultProviderUseCase =>
  ({ execute: async () => ({ provider, model }) }) as unknown as GetDefaultProviderUseCase

const buildLogger = (): Logger => ({
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => buildLogger(),
})

const buildMemoryRepo = () => ({
  findById: async () => null,
  findByIds: async () => [],
  findByConversationId: async () => [],
  create: async (m: any) => m,
  update: async (m: any) => m,
  deleteById: async () => {},
})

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

import type { ApplyAllMemoryChangesUseCase } from "../memory/apply-all-memory-changes.use-case"
import type { DecayConversationMemoryUseCase } from "../memory/decay-conversation-memory.use-case"

const emptyApplyResult = {
  memories: [],
  created: 0,
  updated: 0,
  discarded: 0,
}

const applyAllMemoryChanges = {
  execute: async () => emptyApplyResult,
} as unknown as ApplyAllMemoryChangesUseCase

const decayMemories = {
  execute: vi.fn(async () => ({ deleted: 0 })),
} as unknown as DecayConversationMemoryUseCase

const memoryChangeProposalRepository = {
  create: async (p: any) => p,
  createMany: async () => {},
  findById: async () => null,
  findPendingByConversationId: async () => [],
  findByConversationId: async () => [],
  update: async (p: any) => p,
  markProcessed: async () => {},
  discardPendingByConversationId: async () => {},
}

describe("SendMessageUseCase", () => {
  beforeAll(() => {
    _providerCount = 0
  })

  it("lanza ConversationNotFoundError si la conversacion no existe", async () => {
    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      memoryChangeProposalRepository,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      buildProviderRegistry(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAllMemoryChanges,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
      // S140-N2: early-return path, the engine is never called.
      makeStubChatEngine(),
    )

    await expect(
      async () => {
        const gen = useCase.execute({ conversationId: "nonexistent", content: "Hola" })
        for await (const _ of gen) {
          // consume
        }
      },
    ).rejects.toThrow("Conversation with id 'nonexistent' not found.")
  })

  it("regenera el título después de compactar el contexto", async () => {
    const contextCompaction = {
      needsCompaction: vi.fn(async () => true),
      compact: vi.fn(async () => ({
        ok: true,
        messages: existingMessages,
        summary: null,
        compacted: true,
        summaryGenerated: { id: "sum-1" } as any,
        warning: null,
      })),
    } as unknown as ContextCompactionService
    const generateConversationTitle = {
      execute: vi.fn(async () => ({ title: "New title" })),
    } as unknown as GenerateConversationTitleUseCase
    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepoFor(summaryConversation),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      memoryChangeProposalRepository,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      buildProviderRegistry(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAllMemoryChanges,
      buildSummaryRepo(),
      contextCompaction,
      generateConversationTitle,
      decayMemories,
    )

    const events: Array<{ type: string; title?: string }> = []
    for await (const event of useCase.execute({
      conversationId: "conv-summary",
      content: "Hola",
      locale: "en",
    })) {
      events.push(event)
    }

    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["summary-generated", "title-generated"]),
    )
    expect(events.find((event) => event.type === "title-generated")).toMatchObject({
      title: "New title",
    })
    expect(generateConversationTitle.execute).toHaveBeenCalledWith("conv-summary", {
      locale: "en",
    })
  })

  it("emite evento user-message-saved al guardar el mensaje", async () => {
    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      memoryChangeProposalRepository,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      buildProviderRegistry(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAllMemoryChanges,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    const events: string[] = []
    const gen = useCase.execute({ conversationId: "conv-1", content: "Hola" })

    for await (const event of gen) {
      events.push(event.type)
      if (event.type === "user-message-saved") {
        expect(event.message.role).toBe("user")
        expect(event.message.content).toBe("Hola")
      }
    }

    expect(events).toContain("user-message-saved")
  })

  it("emite chunks de streaming y evento done", async () => {
    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      memoryChangeProposalRepository,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      buildProviderRegistry(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAllMemoryChanges,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    const chunks: string[] = []
    let doneMessage = false
    const gen = useCase.execute({ conversationId: "conv-1", content: "Hola" })

    for await (const event of gen) {
      if (event.type === "chunk") {
        chunks.push(event.content)
      }
      if (event.type === "done") {
        doneMessage = true
        expect(event.message.role).toBe("assistant")
        expect(event.message.content).toBe("Hello from the AI!")
      }
    }

    expect(chunks).toEqual(["Hello ", "from ", "the ", "AI!"])
    expect(doneMessage).toBe(true)
  })

  it("emite evento error si el proveedor no esta configurado", async () => {
    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      memoryChangeProposalRepository,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      buildProviderRegistry(true),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAllMemoryChanges,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    const gen = useCase.execute({ conversationId: "conv-1", content: "Hola" })
    let hasError = false

    for await (const event of gen) {
      if (event.type === "error") {
        hasError = true
        expect(event.error.code).toBe("PROVIDER_NOT_CONFIGURED")
      }
    }

    expect(hasError).toBe(true)
  })
})

describe("SendMessageUseCase — memory proposal flow", () => {
  const LLM_CHUNKS_WITH_PROPOSALS = [
    "Hola ",
    "Alice!\n\n",
    "```memory_proposals\n",
    "[\n",
    '  { "operation": "CREATE", "actor": "Alice", "title": "Estado animo", "description": "Alice esta feliz", "priority": 3 }\n',
    "]\n",
    "```",
  ]

  const buildProviderWithProposals = (): ProviderRegistry => ({
    listRegistered: () => ["ollama"],
    createAdapter: vi.fn(),
    getAdapter: async () => ({
      validateConnection: async () => "available" as const,
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      generateStreaming: function (): AsyncIterable<StreamChunk> {
        return {
          [Symbol.asyncIterator]: () => {
            let i = 0
            return {
              next: async () => {
                if (i < LLM_CHUNKS_WITH_PROPOSALS.length) {
                  return { value: { content: LLM_CHUNKS_WITH_PROPOSALS[i++] }, done: false } as const
                }
                return { value: undefined, done: true } as const
              },
            }
          },
        }
      },
    }),
  })

  const buildUseCaseWithStream = (chunks: StreamChunk[]) => {
    const savedProposals: any[] = []
    const savedAssistantContents: string[] = []

    const messageRepo: MessageRepository = {
      create: async (m: any) => {
        if (m.role === "assistant") savedAssistantContents.push(m.content)
        return m
      },
      findByConversationId: async () => existingMessages,
      findById: async () => null,
      findLastByConversationId: async () => null,
      update: async (m) => m,
      deleteById: async () => {},
      deleteAfterPosition: async () => {},
      clearAlternatives: async () => {},
    findByIds: async () => [],
    }

    const proposalRepo: MemoryChangeProposalRepository = {
      create: async (p: any) => p,
      createMany: async (entities: any[]) => {
        entities.forEach((e) => savedProposals.push(e))
      },
      findById: async () => null,
      findPendingByConversationId: async () =>
        savedProposals.filter((p: any) => p.status === "pending"),
      findByConversationId: async () => [],
      update: async (p: any) => p,
      markProcessed: async () => {},
      discardPendingByConversationId: async () => {},
    }

    const provider: ProviderRegistry = {
      listRegistered: () => ["ollama"],
      createAdapter: vi.fn(),
      getAdapter: async () => ({
        validateConnection: async () => "available" as const,
        listModels: async () => ({ models: [], manualEntryRequired: false }),
        generateStreaming: function (): AsyncIterable<StreamChunk> {
          return {
            [Symbol.asyncIterator]: () => {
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

    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      messageRepo,
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      proposalRepo,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      provider,
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      { execute: async () => emptyApplyResult } as unknown as ApplyAllMemoryChangesUseCase,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    return { useCase, savedProposals, savedAssistantContents }
  }

  it("extrae propuestas, limpia el contenido y lo guarda en BD", async () => {
    const savedProposals: any[] = []
    const savedAssistantContents: string[] = []

    const buildMessageRepoCustom = (): MessageRepository => ({
      create: async (m: any) => {
        if (m.role === "assistant") savedAssistantContents.push(m.content)
        return m
      },
      findByConversationId: async () => existingMessages,
      findById: async () => null,
      findLastByConversationId: async () => null,
      update: async (m) => m,
      deleteById: async () => {},
      deleteAfterPosition: async () => {},
      clearAlternatives: async () => {},
    findByIds: async () => [],
    })

    const proposalRepo: MemoryChangeProposalRepository = {
      create: async (p: any) => p,
      createMany: async (entities: any[]) => {
        entities.forEach((e) => savedProposals.push(e))
      },
      findById: async () => null,
      findPendingByConversationId: async () =>
        savedProposals.filter((p: any) => p.status === "pending"),
      findByConversationId: async () => [],
      update: async (p: any) => p,
      markProcessed: async () => {},
      discardPendingByConversationId: async () => {},
    }

    const applyAll = {
      execute: async () => emptyApplyResult,
    } as unknown as ApplyAllMemoryChangesUseCase

    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepoCustom(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      proposalRepo,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      buildProviderWithProposals(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAll,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    const gen = useCase.execute({
      conversationId: "conv-1",
      content: "Hola",
    })

    const chunks: string[] = []
    for await (const event of gen) {
      if (event.type === "chunk") {
        chunks.push(event.content)
      }
    }

    expect(savedAssistantContents).toHaveLength(1)
    expect(savedAssistantContents[0].includes("memory_proposals")).toBe(false)

    expect(savedProposals).toHaveLength(1)
    expect(savedProposals[0].operation).toBe("CREATE")
    expect(savedProposals[0].actor).toBe("Alice")
    expect(savedProposals[0].status).toBe("pending")
  })

  it("limpia el bloque aunque el modelo también llame a la herramienta", async () => {
    const { useCase, savedProposals, savedAssistantContents } =
      buildUseCaseWithStream([
        { content: "Hola" },
        {
          toolCalls: [
            {
              index: 0,
              id: "c1",
              functionName: "propose_memory_changes",
              argumentsDelta:
                '{"operation":"CREATE","actor":"Alice","title":"Estado","description":"Feliz","priority":3}',
            },
          ],
        },
        {
          content:
            '\n```memory_proposals\n[ { "operation": "CREATE", "actor": "Duplicado", "title": "X", "description": "Y", "priority": 5 } ]\n```',
        },
      ])

    for await (const _ of useCase.execute({
      conversationId: "conv-1",
      content: "Hola",
    })) {
      // consume
    }

    expect(savedAssistantContents[0]).toBe("Hola")
    expect(savedProposals).toHaveLength(1)
    expect(savedProposals[0].actor).toBe("Alice")
  })

  it("usa el bloque cuando el tool call no produce propuestas válidas", async () => {
    const { useCase, savedProposals, savedAssistantContents } =
      buildUseCaseWithStream([
        { content: "Hola" },
        {
          toolCalls: [
            {
              index: 0,
              id: "c1",
              functionName: "otra_herramienta",
              argumentsDelta: "{}",
            },
          ],
        },
        {
          content:
            '\n```memory_proposals\n[ { "operation": "CREATE", "actor": "Alice", "title": "Estado", "description": "Feliz", "priority": 9 } ]\n```',
        },
      ])

    for await (const _ of useCase.execute({
      conversationId: "conv-1",
      content: "Hola",
    })) {
      // consume
    }

    expect(savedAssistantContents[0]).toBe("Hola")
    expect(savedProposals).toHaveLength(1)
    expect(savedProposals[0].priority).toBe(9)
  })

  it("guarda las propuestas antes de emitir done", async () => {
    const { useCase, savedProposals } = buildUseCaseWithStream([
      { content: "Hola" },
      {
        toolCalls: [
          {
            index: 0,
            id: "c1",
            functionName: "propose_memory_changes",
            argumentsDelta:
              '{"operation":"CREATE","actor":"Alice","title":"Estado","description":"Feliz","priority":3}',
          },
        ],
      },
    ])

    let proposalsAtDone = -1
    for await (const event of useCase.execute({
      conversationId: "conv-1",
      content: "Hola",
    })) {
      if (event.type === "done") {
        proposalsAtDone = savedProposals.length
      }
    }

    expect(proposalsAtDone).toBe(1)
  })

  it("guarda las propuestas aunque la respuesta solo traiga tool call", async () => {
    const { useCase, savedProposals, savedAssistantContents } =
      buildUseCaseWithStream([
        {
          toolCalls: [
            {
              index: 0,
              id: "c1",
              functionName: "propose_memory_changes",
              argumentsDelta:
                '{"operation":"CREATE","actor":"Alice","title":"Estado","description":"Feliz","priority":3}',
            },
          ],
        },
      ])

    const events: any[] = []
    for await (const event of useCase.execute({
      conversationId: "conv-1",
      content: "Hola",
    })) {
      events.push(event)
    }

    expect(savedAssistantContents).toHaveLength(0)
    expect(savedProposals).toHaveLength(1)
    expect(
      events.some(
        (event) =>
          event.type === "error" && event.error.code === "EMPTY_RESPONSE",
      ),
    ).toBe(true)
  })

  it("aplica automaticamente las propuestas en modo auto", async () => {
    const savedProposals: any[] = []
    const createdMemories: any[] = []

    const buildMemoryRepoWithTrack = () => ({
      findById: async () => null,
      findByIds: async () => [],
      findByConversationId: async () => [],
      create: async (m: any) => {
        createdMemories.push(m)
        return m
      },
      update: async (m: any) => m,
      deleteById: async () => {},
    })

    const proposalRepo: MemoryChangeProposalRepository = {
      create: async (p: any) => p,
      createMany: async (entities: any[]) => {
        entities.forEach((e) => savedProposals.push(e))
      },
      findById: async () => null,
      findPendingByConversationId: async () =>
        savedProposals.filter((p: any) => p.status === "pending"),
      findByConversationId: async () => [],
      update: async (p: any) => p,
      markProcessed: async (id: string, status: any, processedBy: any) => {
        const idx = savedProposals.findIndex((sp: any) => sp.id === id)
        if (idx !== -1) {
          savedProposals[idx] = savedProposals[idx].markProcessed(processedBy as any, status as any)
        }
      },
      discardPendingByConversationId: async () => {},
    }

    const applyAll = {
      execute: async (input: {
        conversationId: string
        processedBy: string
      }) => {
        const pending = savedProposals.filter(
          (p: any) => p.status === "pending",
        )
        for (const proposal of pending) {
          createdMemories.push({
            id: proposal.id,
            actor: proposal.actor,
            title: proposal.title,
          })
          await (proposalRepo.markProcessed as any)(
            proposal.id,
            "applied",
            input.processedBy,
          )
        }
        return {
          memories: createdMemories.map((m: any) => ({
            id: m.id,
            conversationId: input.conversationId,
            actor: m.actor,
            title: m.title,
            description: "",
            priority: 5,
            createdBy: "assistant",
            updatedBy: "system",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          })),
          created: pending.length,
          updated: 0,
          discarded: 0,
        }
      },
    } as unknown as ApplyAllMemoryChangesUseCase

    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepo(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepoWithTrack(),
      proposalRepo,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      buildProviderWithProposals(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAll,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    const gen = useCase.execute({
      conversationId: "conv-1",
      content: "Hola",
    })

    for await (const _ of gen) {
      // consume
    }

    expect(savedProposals).toHaveLength(1)
    expect(savedProposals[0].status).toBe("applied")
    expect(createdMemories).toHaveLength(1)
    expect(createdMemories[0].actor).toBe("Alice")
    expect(createdMemories[0].title).toBe("Estado animo")
  })

  it("extrae propuestas desde tool calls nativos y omite el bloque markdown del systemPrompt", async () => {
    const savedProposals: any[] = []
    const savedAssistantContents: string[] = []
    const buildSystemPrompts: string[] = []

    const buildMessageRepoCustom = (): MessageRepository => ({
      create: async (m: any) => {
        if (m.role === "assistant") savedAssistantContents.push(m.content)
        return m
      },
      findByConversationId: async () => existingMessages,
      findById: async () => null,
      findLastByConversationId: async () => null,
      update: async (m) => m,
      deleteById: async () => {},
      deleteAfterPosition: async () => {},
      clearAlternatives: async () => {},
    findByIds: async () => [],
    })

    const proposalRepo: MemoryChangeProposalRepository = {
      create: async (p: any) => p,
      createMany: async (entities: any[]) => {
        entities.forEach((e) => savedProposals.push(e))
      },
      findById: async () => null,
      findPendingByConversationId: async () =>
        savedProposals.filter((p: any) => p.status === "pending"),
      findByConversationId: async () => [],
      update: async (p: any) => p,
      markProcessed: async () => {},
      discardPendingByConversationId: async () => {},
    }

    const promptContextBuilder: PromptContextBuilder = {
      build: async (params: any) => {
        buildSystemPrompts.push(params.enableMemoryProposalTool ? "ON" : "OFF")
        return {
          systemPrompt: params.enableMemoryProposalTool
            ? "Eres un personaje. Sin bloque markdown."
            : "Eres un personaje. ```memory_proposals ... ```",
          messages: [{ role: "user", content: "Hola" }],
        }
      },
      buildWithSections: async (params: any) => {
        buildSystemPrompts.push(params.enableMemoryProposalTool ? "ON" : "OFF")
        return {
          context: {
            systemPrompt: params.enableMemoryProposalTool
              ? "Eres un personaje. Sin bloque markdown."
              : "Eres un personaje. ```memory_proposals ... ```",
            messages: [{ role: "user", content: "Hola" }],
          },
          sections: [],
        }
      },
    }

    const buildProviderWithToolCalls = (): ProviderRegistry => ({
      listRegistered: () => ["ollama"],
      createAdapter: vi.fn(),
      getAdapter: async () => ({
        validateConnection: async () => "available" as const,
        listModels: async () => ({ models: [], manualEntryRequired: false }),
        generateStreaming: function (): AsyncIterable<StreamChunk> {
          return {
            [Symbol.asyncIterator]: () => {
              const chunks: StreamChunk[] = [
                { content: "Hola, " },
                {
                  toolCalls: [
                    {
                      index: 0,
                      id: "c1",
                      functionName: "propose_memory_changes",
                      argumentsDelta: '{"operation":"CREATE","actor":"Alice","title":"Estado","description":"Feliz","priority":3}',
                    },
                  ],
                },
                { content: " mundo" },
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
    })

    const applyAll = {
      execute: async () => emptyApplyResult,
    } as unknown as ApplyAllMemoryChangesUseCase

    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepoCustom(),
      buildMessageHistoryRepository(() => existingMessages),
      buildCharacterRepo(),
      buildMemoryRepo(),
      proposalRepo,
      promptContextBuilder,
      playerCharacterRepository,
      buildProviderWithToolCalls(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAll,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    const gen = useCase.execute({ conversationId: "conv-1", content: "Hola" })
    for await (const _ of gen) {
      // consume
    }

    expect(buildSystemPrompts[0]).toBe("ON")
    expect(buildSystemPrompts[0]).not.toContain("memory_proposals")
    expect(savedProposals).toHaveLength(1)
    expect(savedProposals[0].operation).toBe("CREATE")
    expect(savedProposals[0].actor).toBe("Alice")
    expect(savedProposals[0].title).toBe("Estado")
    expect(savedProposals[0].priority).toBe(3)
    expect(savedAssistantContents[0]).toBe("Hola,  mundo")
    expect(savedAssistantContents[0].includes("memory_proposals")).toBe(false)
  })

  it("filtra OOC de mensajes previos y preserva el del ultimo mensaje del usuario", async () => {
    const builtContexts: PromptContext[] = []

    const existingMessagesWithOoc = [
      Message.create({
        id: "msg-0",
        conversationId: "conv-1",
        role: "user",
        content: "Mensaje viejo //instruccion vieja//",
        position: 0,
        alternatives: [],
        alternativesCursor: 0,
        createdAt: now,
        editedAt: null,
      }),
      Message.create({
        id: "msg-1",
        conversationId: "conv-1",
        role: "assistant",
        content: "OK",
        position: 1,
        alternatives: [],
        alternativesCursor: 0,
        createdAt: now,
        editedAt: null,
      }),
    ]

    const buildMessageRepoWithOocHistory = (): MessageRepository => ({
      create: async (m) => m,
      findByConversationId: async () => existingMessagesWithOoc,
      findById: async () => null,
      findLastByConversationId: async () => null,
      update: async (m) => m,
      deleteById: async () => {},
      deleteAfterPosition: async () => {},
      clearAlternatives: async () => {},
    findByIds: async () => [],
    })

    const buildOocContext = (params: any): PromptContext => {
      const messages = params.messages as Array<{ role: "user" | "assistant"; content: string }>
      const lastUserIdx = params.filterOocFromHistory
        ? messages.map((m) => m.role).lastIndexOf("user")
        : -1
      const ctxMessages = messages.map((m, idx) => {
        if (
          params.filterOocFromHistory &&
          m.role === "user" &&
          idx !== lastUserIdx
        ) {
          const cleaned = m.content.replace(/\/\/[^\n]*?\/\//g, "")
          return { role: m.role, content: cleaned.trim() }
        }
        return { role: m.role, content: m.content }
      })
      const ctx: PromptContext = {
        systemPrompt: params.enableMemoryProposalTool
          ? "system sin bloque markdown"
          : "system con bloque markdown",
        messages: ctxMessages,
      }
      builtContexts.push(ctx)
      return ctx
    }

    const promptContextBuilder: PromptContextBuilder = {
      build: async (params: any) => buildOocContext(params),
      buildWithSections: async (params: any) => ({
        context: buildOocContext(params),
        sections: [],
      }),
    }

    const useCase = buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      buildMessageRepoWithOocHistory(),
      buildMessageHistoryRepository(() => existingMessagesWithOoc),
      buildCharacterRepo(),
      buildMemoryRepo(),
      buildProposalRepoForOoc(),
      promptContextBuilder,
      playerCharacterRepository,
      buildProviderRegistry(),
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      buildApplyAllForOoc(),
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )

    const gen = useCase.execute({
      conversationId: "conv-1",
      content: "Mensaje nuevo //instruccion nueva//",
    })
    for await (const _ of gen) {
      // consume
    }

    expect(builtContexts).toHaveLength(1)
    const ctx = builtContexts[0]
    const oldUserMsg = ctx.messages.find((m) => m.content.includes("Mensaje viejo"))
    expect(oldUserMsg).toBeDefined()
    expect(oldUserMsg!.content).not.toContain("instruccion vieja")
    const newUserMsg = ctx.messages[ctx.messages.length - 1]
    expect(newUserMsg.content).toBe("Mensaje nuevo //instruccion nueva//")
  })

  it("ejecuta el barrido de auto-degradación tras cada mensaje en modo silent", async () => {
    const execute = vi.mocked(decayMemories.execute)
    execute.mockClear()
    const useCase = buildSendMessageUseCase(buildConversationRepoFor(activeConversation))

    const gen = useCase.execute({ conversationId: "conv-1", content: "Hola" })
    for await (const _ of gen) {
      // consume
    }

    expect(execute).toHaveBeenCalledWith({ conversationId: "conv-1" })
  })

  it("no ejecuta el barrido tras un mensaje en modo manual", async () => {
    const execute = vi.mocked(decayMemories.execute)
    execute.mockClear()
    const useCase = buildSendMessageUseCase(buildConversationRepoFor(manualDecayConversation))

    const gen = useCase.execute({ conversationId: "conv-manual-decay", content: "Hola" })
    for await (const _ of gen) {
      // consume
    }

    expect(execute).not.toHaveBeenCalled()
  })

  it("no ejecuta el barrido tras un mensaje en modo off", async () => {
    const execute = vi.mocked(decayMemories.execute)
    execute.mockClear()
    const useCase = buildSendMessageUseCase(buildConversationRepoFor(offDecayConversation))

    const gen = useCase.execute({ conversationId: "conv-off-decay", content: "Hola" })
    for await (const _ of gen) {
      // consume
    }

    expect(execute).not.toHaveBeenCalled()
  })
})

describe("SendMessageUseCase — output guardrails", () => {
  const buildNastyProvider = (chunks: string[]): ProviderRegistry => ({
    listRegistered: () => ["ollama"],
    createAdapter: vi.fn(),
    getAdapter: async () => ({
      validateConnection: async () => "available" as const,
      listModels: async () => ({ models: [], manualEntryRequired: false }),
      generateStreaming: function (): AsyncIterable<StreamChunk> {
        return {
          [Symbol.asyncIterator]: () => {
            let i = 0
            return {
              next: async () => {
                if (i < chunks.length) {
                  return { value: { content: chunks[i++] }, done: false } as const
                }
                return { value: undefined, done: true } as const
              },
            }
          },
        }
      },
    }),
  })

  const buildUseCase = (
    provider: ProviderRegistry,
    repo: MessageRepository,
    characterRepo: CharacterRepository = buildCharacterRepo(),
  ): SendMessageUseCase => {
    const history = buildMessageHistoryRepository((conversationId) =>
      repo.findByConversationId(conversationId),
    )
    return buildSendMessageUseCaseWithEngine(
      buildConversationRepo(),
      repo,
      history,
      characterRepo,
      buildMemoryRepo(),
      memoryChangeProposalRepository,
      buildPromptContextBuilder(),
      playerCharacterRepository,
      provider,
      buildLogger(),
      buildDefaultProvider(),
      providerInstanceRepository,
      applyAllMemoryChanges,
      buildSummaryRepo(),
      buildContextCompaction(),
      buildGenerateConversationTitle(),
      decayMemories,
    )
  }

  it("limpia Markdown, emojis y bordes antes de guardar la respuesta", async () => {
    const savedAssistantContents: string[] = []
    const useCase = buildUseCase(
      buildNastyProvider(["\n\n## Título\n", "**Hola** 😊\n", "- uno\n- dos"]),
      buildCapturingMessageRepo(savedAssistantContents),
    )

    const chunks: string[] = []
    const gen = useCase.execute({ conversationId: "conv-1", content: "Hola" })
    for await (const event of gen) {
      if (event.type === "chunk") chunks.push(event.content)
    }

    expect(chunks[0]).toBe("## Título\n")
    expect(savedAssistantContents[0]).toBe("Título\nHola\nuno\ndos")
  })

  it("conserva los emojis cuando las Instrucciones del personaje los mencionan", async () => {
    const versionWithEmojis = CharacterVersion.create({
      id: "ver-emoji",
      characterId: "char-1",
      name: "Test",
      subtitle: null,
      profileImageAssetId: null,
      description: "A test character",
      instructions: "Puede usar emojis cuando esté contenta.",
      greeting: "Hello!",
      versionNumber: 1,
      createdAt: now,
      cards: [],
    })
    const characterRepo: CharacterRepository = {
      ...buildCharacterRepo(),
      findById: async () => ({ character, currentVersion: versionWithEmojis }),
      findVersionById: async () => versionWithEmojis,
    }

    const savedAssistantContents: string[] = []
    const useCase = buildUseCase(
      buildNastyProvider(["¡Qué alegría! 😊\n\n"]),
      buildCapturingMessageRepo(savedAssistantContents),
      characterRepo,
    )

    const gen = useCase.execute({ conversationId: "conv-1", content: "Hola" })
    for await (const _ of gen) {
      // consume
    }

    expect(savedAssistantContents[0]).toBe("¡Qué alegría! 😊")
  })
})

function buildSendMessageUseCase(
  repo: ConversationRepository,
  chatEngine?: unknown,
  calibration?: unknown,
): SendMessageUseCase {
  return buildSendMessageUseCaseWithEngine(
    repo,
    buildMessageRepo(),
    buildMessageHistoryRepository(() => existingMessages),
    buildCharacterRepo(),
    buildMemoryRepo(),
    memoryChangeProposalRepository,
    buildPromptContextBuilder(),
    playerCharacterRepository,
    buildProviderRegistry(),
    buildLogger(),
    buildDefaultProvider(),
    providerInstanceRepository,
    applyAllMemoryChanges,
    buildSummaryRepo(),
    buildContextCompaction(),
    buildGenerateConversationTitle(),
    decayMemories,
    chatEngine as never,
    calibration as never,
  )
}

function buildProposalRepoForOoc(): MemoryChangeProposalRepository {
  return {
    create: async (p: any) => p,
    createMany: async () => {},
    findById: async () => null,
    findPendingByConversationId: async () => [],
    findByConversationId: async () => [],
    update: async (p: any) => p,
    markProcessed: async () => {},
    discardPendingByConversationId: async () => {},
  }
}

function buildApplyAllForOoc(): ApplyAllMemoryChangesUseCase {
  return {
    execute: async () => emptyApplyResult,
  } as unknown as ApplyAllMemoryChangesUseCase
}

function buildCapturingMessageRepo(savedAssistantContents: string[]): MessageRepository {
  return {
    create: async (m) => {
      if (m.role === "assistant") savedAssistantContents.push(m.content)
      return m
    },
    findByConversationId: async () => existingMessages,
    findById: async () => null,
    findLastByConversationId: async () => null,
    update: async (m) => m,
    deleteById: async () => {},
    deleteAfterPosition: async () => {},
    clearAlternatives: async () => {},
    findByIds: async () => [],
  }
}

describe("SendMessageUseCase — S139 calibration", () => {
  it("S139-CAL-2: records the observed usage and emits it on the done event", async () => {
    const calibration = new FakeTokenCalibrationPort()
    const chatEngine = buildUsageChatEngine({
      calibration,
      promptTokens: 120,
      completionTokens: 80,
      estimatedPromptTokens: 160,
      rawEstimatedPromptTokens: 100,
    })
    const useCase = buildSendMessageUseCase(
      buildConversationRepoFor(activeConversation),
      chatEngine,
      calibration,
    )

    const events: Array<Record<string, unknown>> = []
    for await (const event of useCase.execute({
      conversationId: "conv-1",
      content: "Hola",
    })) {
      events.push(event as unknown as Record<string, unknown>)
    }

    expect(calibration.records).toHaveLength(1)
    expect(calibration.records[0].observedPromptTokens).toBe(120)
    expect(calibration.records[0].estimatedPromptTokens).toBe(100)
    expect(calibration.records[0].key).toContain("conv-1")
    expect(calibration.records[0].key).toContain("ollama")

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
function buildSendMessageUseCaseWithEngine(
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
    DecayConversationMemoryUseCase,
    chatEngine?: ChatEngine,
    tokenCalibration?: TokenCalibrationPort,
  ]
): SendMessageUseCase {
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
    decayMemories,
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

  return new SendMessageUseCase({
    conversationRepository,
    messageRepository,
    messageHistoryRepository,
    logger,
    decayMemories,
    chatEngine: engine,
    tokenCalibration,
  })
}

/**
 * S141-T1/T3/T4: `SendMessageDeps` is exported, `tokenCalibration` is optional
 * (the literal omits it) and dead deps are rejected as excess properties.
 */
function assertSendMessageDepsContract(): void {
  const deps = {
    conversationRepository: buildConversationRepo(),
    messageRepository: buildMessageRepo(),
    messageHistoryRepository: buildMessageHistoryRepository(
      () => existingMessages,
    ),
    logger: buildLogger(),
    decayMemories,
    chatEngine: makeStubChatEngine(),
  } satisfies SendMessageDeps

  void new SendMessageUseCase(deps)

  const characterRepository = buildCharacterRepo()
  // @ts-expect-error S141-T4: characterRepository is not part of SendMessageDeps
  const deadDeps: SendMessageDeps = { ...deps, characterRepository }
  void deadDeps
}

function sendMessageUseCaseWithoutChatEngine(): SendMessageUseCase {
  // @ts-expect-error S141-T2: chatEngine is required in SendMessageDeps
  return new SendMessageUseCase({
    conversationRepository: buildConversationRepo(),
    messageRepository: buildMessageRepo(),
    messageHistoryRepository: buildMessageHistoryRepository(
      () => existingMessages,
    ),
    logger: buildLogger(),
    decayMemories,
  })
}

// Keep the type-only helpers referenced so lint does not flag them as dead code.
void assertSendMessageDepsContract
void sendMessageUseCaseWithoutChatEngine

describe("S148 SendMessageUseCase eager message RAG indexing", () => {
  it("EAG1: saves the user and assistant messages before fire-and-forget indexing and never awaits it", async () => {
    const order: string[] = []
    const pending = new Promise<void>(() => {})
    const messageRepository = {
      ...buildMessageRepo(),
      create: vi.fn(async (message: Message) => {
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
          characterVersion: version,
          memories: [],
          compactionSummary: null,
          outputTokens: 1024,
        }
      },
      async *streamReply() {
        yield* [] as never[]
        return { ok: true as const, content: "Reply content", proposals: [] }
      },
      ensureTitle: async () => null,
      applyMemoryProposals: async () => {},
      refreshTitle: async () => null,
    } as unknown as ChatEngine
    const useCase = new SendMessageUseCase({
      conversationRepository: buildConversationRepo(),
      messageRepository,
      messageHistoryRepository: buildMessageHistoryRepository(() => []),
      logger: buildLogger(),
      decayMemories,
      chatEngine,
      onMessageChanged,
    } as never)

    const generator = useCase.execute({
      conversationId: "conv-1",
      content: "Tell me about the dragon",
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
    expect(onMessageChanged).toHaveBeenCalledTimes(2)
    expect(onMessageChanged.mock.calls.map((call) => call[0].role)).toEqual([
      "user",
      "assistant",
    ])
    expect(order.indexOf("save:user")).toBeLessThan(order.indexOf("index:user"))
    expect(order.indexOf("save:assistant")).toBeLessThan(
      order.indexOf("index:assistant"),
    )
  })
})
