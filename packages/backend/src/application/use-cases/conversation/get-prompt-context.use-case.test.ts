import { describe, it, expect, vi } from "vitest"

import { GetPromptContextUseCase } from "./get-prompt-context.use-case"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import { buildMessageHistoryRepository } from "../../../test-utils/message-history"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import type { PromptContextBuilder } from "../../../domain/ports/prompt-context-builder"
import type { PlayerCharacterRepository } from "../../../domain/ports/player-character.repository"
import { ConversationContextLoader } from "../../services/conversation-context-loader.service"
import { ContextCompiler } from "../../services/context-compiler.service"
import type { ContextCompactionService } from "../../services/context-compaction.service"
import { Conversation } from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import { Character } from "../../../domain/entities/character.entity"
import { CharacterVersion } from "../../../domain/entities/character-version.entity"
import { Summary } from "../../../domain/entities/summary.entity"
import { Memory } from "../../../domain/entities/memory.entity"
import {
  createFakeBoundTokenCounter,
  createFakeTokenCounter,
} from "../../../test-utils/tokenizer"

const playerCharacterRepository = {
  findById: async () => null,
  list: async () => [],
  create: async (pc: unknown) => pc,
  update: async (pc: unknown) => pc,
  delete: async () => {},
} as unknown as PlayerCharacterRepository

const now = new Date()
const character = Character.create({ id: "char-1", name: "TestChar", createdAt: now, updatedAt: now })
const version = CharacterVersion.create({
  id: "ver-1", characterId: "char-1", name: "TestChar",
  subtitle: null,   profileImageAssetId: null,
  description: "A test character", instructions: null,
  greeting: "Hello!", versionNumber: 3, createdAt: now, cards: [],
})

const activeConv = Conversation.create({
  id: "conv-1",
  versionId: "ver-1",
  title: null,
  titleSource: null,
  model: null,
  provider: null,
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  contextWindow: 8192,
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

const buildMessages = (count: number): Message[] =>
  Array.from({ length: count }, (_, i) =>
    Message.create({
      id: `msg-${i}`,
      conversationId: "conv-1",
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Message ${i}`,
      position: i,
      alternatives: [],
      alternativesCursor: 0,
      createdAt: now,
      editedAt: null,
    }),
  )

const buildMemory = (): Memory =>
  Memory.reconstruct({
    id: "mem-1", conversationId: "conv-1",
    actor: "TestChar", title: "Test memory", description: "A memory",
    priority: 5, createdBy: "assistant", updatedBy: "system",
    createdAt: now, updatedAt: now,
  })

const buildSummary = (): Summary =>
  Summary.reconstruct({
    id: "sum-1", conversationId: "conv-1",
    content: "A summary of the conversation.",
    firstMessageId: "msg-0", lastMessageId: "msg-5",
    model: "test-model", provider: "ollama",
    createdAt: now, editedAt: null,
  })

let _capturedBuildParams: Record<string, unknown> = {}

const buildConversationRepo = (conv: Conversation, nonexistentIds: string[] = []): ConversationRepository => ({
  create: async (c) => c,
  findById: async (id) => (nonexistentIds.includes(id) ? null : conv),
  listByCharacterId: async () => [],
  listByCharacterIds: async () => [],
  existsByAssetId: async () => false,
  list: async () => [],
  update: async (c) => c,
  updateSettings: async (_id, _s) => conv,
  clearProviderInstanceId: async () => {},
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

const buildMemoryRepo = (memories: Memory[]): MemoryRepository =>
  ({
    findById: async () => null,
    findByIds: async () => memories,
    findByConversationId: async () => memories,
    create: async (m) => m,
    update: async (m) => m,
    deleteById: async () => {},
  }) as MemoryRepository

const buildSummaryRepo = (summary: Summary | null): SummaryRepository => ({
  findById: async () => summary,
  findByConversationId: async () => summary ? [summary] : [],
  findLatestByConversationId: async () => summary,
  create: async (s) => s,
  update: async (s) => s,
  deleteById: async () => {},
  deleteByIds: async () => {},
})

const makeContext = (params: {
  messages?: Message[]
}): { systemPrompt: string; messages: { role: "user" | "assistant"; content: string }[] } => {
  _capturedBuildParams = params as unknown as Record<string, unknown>
  return {
    systemPrompt: `Eres TestChar. A test character.\n\n## Personalidad\nNombre: TestChar`,
    messages: (params.messages ?? []).map((m: any) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
  }
}

const buildPromptContextBuilder = (): PromptContextBuilder => ({
  build: async (params) => makeContext(params),
  buildWithSections: async (params) => ({
    context: makeContext(params),
    sections: [],
  }),
})

const buildMessageRepo = (messages: Message[]): MessageRepository => ({
  create: async (m) => m,
  findByConversationId: async () => messages,
  findById: async (id) => messages.find((m) => m.id === id) ?? null,
  findLastByConversationId: async () => messages.at(-1) ?? null,
  update: async (m) => m,
  deleteById: async () => {},
  deleteAfterPosition: async () => {},
  clearAlternatives: async () => {},
  findByIds: async () => [],
})

function buildUseCase(params: {
  conv?: Conversation
  nonexistentIds?: string[]
  messages?: Message[]
  memories?: Memory[]
  summary?: Summary | null
  compilerCounter?: unknown
}) {
  _capturedBuildParams = {}
  const messages = params.messages ?? buildMessages(12)
  const conv = params.conv ?? activeConv
  const builder = buildPromptContextBuilder()
  const loader = new ConversationContextLoader({
    conversationRepository: buildConversationRepo(
      conv,
      params.nonexistentIds ?? [],
    ),
    characterRepository: buildCharacterRepo(),
    messageHistoryRepository: buildMessageHistoryRepository(() => messages),
    messageRepository: buildMessageRepo(messages),
    memoryRepository: buildMemoryRepo(params.memories ?? []),
    summaryRepository: buildSummaryRepo(params.summary ?? null),
    playerCharacterRepository,
  })
  const compiler = new ContextCompiler(builder, params.compilerCounter as never)
  const contextCompaction = {
    needsCompaction: async () => false,
  } as unknown as ContextCompactionService
  return new GetPromptContextUseCase(loader, compiler, contextCompaction)
}

describe("S148 GetPromptContextUseCase recalled excerpts", () => {
  it("PCT1: includes the loaded excerpts in compaction and the compiler", async () => {
    const excerpts = [
      {
        messageId: "msg-old-1",
        position: 2,
        role: "assistant" as const,
        chunkIndex: 0,
        text: "El dragón escupe fuego en el bosque.",
        score: 0.91,
      },
    ]
    const messageRag = {
      enabled: true,
      recalled: 1,
      tokens: 12,
      budget: 800,
      selection: [
        {
          messageId: "msg-old-1",
          position: 2,
          chunkIndex: 0,
          included: true,
          score: 0.91,
          reason: "semantic" as const,
        },
      ],
    }
    const loader = {
      load: vi.fn(async () => ({
        conversation: activeConv,
        characterVersion: version,
        character,
        latestSummary: null,
        messagesAfterSummary: [],
        pendingMessages: [],
        excludedMessageId: null,
        messages: [],
        memories: [],
        promptMemories: [],
        memorySelection: [],
        recalledExcerpts: excerpts,
        messageRag,
        playerCharacter: undefined,
      })),
    } as unknown as ConversationContextLoader
    const needsCompaction = vi.fn(async () => false)
    const contextCompaction = {
      needsCompaction,
      compact: vi.fn(),
    } as unknown as ContextCompactionService
    const compile = vi.fn(async (input: {
      recalledExcerpts?: unknown[]
      messageRag?: unknown
    }) => ({
      context: { systemPrompt: "System", messages: [] },
      manifest: { messageRag: input.messageRag },
    }))
    const contextCompiler = { compile } as unknown as ContextCompiler
    const useCase = new GetPromptContextUseCase(
      loader,
      contextCompiler,
      contextCompaction,
    )

    const result = await useCase.execute("conv-1", "Tell me about the dragon", "en")

    expect(needsCompaction).toHaveBeenCalledWith(
      expect.objectContaining({ recalledExcerpts: excerpts }),
    )
    expect(compile).toHaveBeenCalledWith(
      expect.objectContaining({
        recalledExcerpts: excerpts,
        messageRag,
      }),
    )
    expect(result.manifest?.messageRag).toEqual(messageRag)
  })
})

describe("GetPromptContextUseCase", () => {
  it("construye contexto con system prompt y mensajes recientes", async () => {
    const useCase = buildUseCase({})
    const result = await useCase.execute("conv-1")
    expect(result.systemPrompt).toContain("TestChar")
    expect(result.messages).toHaveLength(12)
    expect(result.messages[0].role).toBe("user")
    expect(result.messages[0].content).toBe("Message 0")
    expect(result.messages[11].role).toBe("assistant")
    expect(result.messages[11].content).toBe("Message 11")
  })

  it("incluye pendingMessage como último user message", async () => {
    const useCase = buildUseCase({})
    const result = await useCase.execute("conv-1", "Hola, esto es un mensaje pendiente")
    expect(result.messages).toHaveLength(13)
    expect(result.messages[12].role).toBe("user")
    expect(result.messages[12].content).toBe("Hola, esto es un mensaje pendiente")
  })

  it("incluye summary en metadata cuando existe", async () => {
    const summary = buildSummary()
    const useCase = buildUseCase({ summary })
    const result = await useCase.execute("conv-1")
    expect(result.metadata.summaryId).toBe("sum-1")
  })

  it("summaryId es null cuando no hay summary", async () => {
    const useCase = buildUseCase({ summary: null })
    const result = await useCase.execute("conv-1")
    expect(result.metadata.summaryId).toBeNull()
  })

  it("incluye metadata correcta", async () => {
    const memories = [buildMemory()]
    const useCase = buildUseCase({ memories })
    const result = await useCase.execute("conv-1")
    expect(result.metadata.characterName).toBe("TestChar")
    expect(result.metadata.characterVersion).toBe(3)
    expect(result.metadata.memoryCount).toBe(1)
    expect(result.metadata.recentMessageCount).toBe(12)
    expect(result.metadata.totalContextMessages).toBe(12)
    expect(result.metadata.totalCharacters).toBeGreaterThan(0)
    expect(result.metadata.compactionThreshold).toBe(80)
  })

  it("estima los tokens y respeta la ventana configurada", async () => {
    const useCase = buildUseCase({})
    const result = await useCase.execute("conv-1")

    expect(result.metadata.systemTokens).toBeGreaterThan(0)
    expect(result.metadata.messageTokens).toBeGreaterThan(0)
    expect(result.metadata.inputTokens).toBe(
      result.metadata.systemTokens + result.metadata.messageTokens,
    )
    expect(result.metadata.outputReserve).toBe(2048)
    expect(result.metadata.totalTokens).toBe(result.metadata.inputTokens + 2048)
    expect(result.metadata.contextWindow).toBe(8192)
    expect(result.metadata.contextPercent).toBe(
      Math.round((result.metadata.totalTokens / 8192) * 100),
    )
  })

  it("cuenta el mensaje pendiente en la estimación", async () => {
    const useCase = buildUseCase({})
    const withoutDraft = await useCase.execute("conv-1")
    const withDraft = await useCase.execute(
      "conv-1",
      "Un borrador bastante más largo que el mensaje pendiente normal",
    )

    expect(withDraft.metadata.messageTokens).toBeGreaterThan(
      withoutDraft.metadata.messageTokens,
    )
    expect(withDraft.metadata.totalTokens).toBeGreaterThan(
      withoutDraft.metadata.totalTokens,
    )
  })

  it("lanza ConversationNotFoundError si no existe", async () => {
    const useCase = buildUseCase({ nonexistentIds: ["nonexistent"] })
    await expect(useCase.execute("nonexistent")).rejects.toThrow("Conversation with id 'nonexistent' not found.")
  })

  it("S140-N7: without a bound counter it keeps the manifest toolTokens", async () => {
    const bound = createFakeBoundTokenCounter({
      info: {
        family: "o200k_base",
        source: "exact",
        model: "gpt-4o",
        calibrationFactor: null,
      },
      countText: (text) => text.length,
      messageOverhead: 4,
      toolOverhead: 250,
    })
    const useCase = buildUseCase({
      compilerCounter: createFakeTokenCounter(bound),
    })

    const result = await useCase.execute("conv-1")

    // The legacy estimator emits toolTokens 0 but the compiler manifest still
    // knows the real tool overhead; the metadata must not overwrite it with 0.
    expect(result.metadata.toolTokens).toBe(250)
  })
})
