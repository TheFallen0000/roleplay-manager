import { describe, it, expect, vi } from "vitest"

import { estimateTextTokens } from "@workspace/shared/lib/token-estimate"
import {
  translate,
  type Locale,
  type TranslationParams,
} from "@workspace/shared/i18n"

import {
  GenerateSummaryUseCase,
  splitIntoChunks,
} from "./generate-summary.use-case"
import type {
  GenerateSummaryDeps,
  GenerateSummaryRetrievalDeps,
} from "./generate-summary.use-case"
import type { DefaultProviderConfig } from "@workspace/shared/types/provider"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import { buildMessageHistoryRepository } from "../../../test-utils/message-history"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { PlayerCharacterRepository } from "../../../domain/ports/player-character.repository"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import type { ProviderRegistry, ProviderPort } from "../../../domain/ports/provider.port"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import { GetDefaultProviderUseCase } from "../provider/get-default-provider.use-case"
import type { Logger } from "../../../domain/ports/logger.port"
import type { PromptContext } from "../../../domain/value-objects/prompt-context"
import {
  Conversation,
  type ConversationProps,
} from "../../../domain/entities/conversation.entity"
import { Memory } from "../../../domain/entities/memory.entity"
import { PlayerCharacter } from "../../../domain/entities/player-character.entity"
import { Message } from "../../../domain/entities/message.entity"
import { selectMemoriesForPrompt } from "../../services/memory-retrieval.service"
import {
  createFakeBoundTokenCounter,
  createFakeTokenCounter,
  createLegacyBoundTokenCounter,
} from "../../../test-utils/tokenizer"
import type { BoundTokenCounter } from "../../../domain/ports/token-counter.port"
import type {
  MemoryHybridRetrievalInput,
  MemoryHybridRetrievalService,
} from "../../services/memory-hybrid-retrieval.service"

const buildConversationEntity = (
  overrides: Partial<ConversationProps> = {},
): Conversation =>
  Conversation.create({
    id: "conv-1",
    versionId: "ver-1",
    title: null,
    titleSource: null,
    model: "llama3",
    provider: "ollama",
    providerInstanceId: null,
    recentMessageCount: 10,
    summaryFrequency: 15,
    contextWindow: 2_500,
    compactionThreshold: 80,
    temperature: 0.7,
    maxTokens: 2_048,
    topP: 0.9,
    frequencyPenalty: 0,
    presencePenalty: 0,
    stopSequences: [],
    memoryProposalMode: "auto",
    createdAt: new Date("2026-11-06T12:00:00.000Z"),
    updatedAt: new Date("2026-11-06T12:00:00.000Z"),
    ...overrides,
  })

const buildConversationRepo = (
  exists: boolean,
  conversation: Conversation = buildConversationEntity(),
): ConversationRepository => ({
  findById: async () =>
    exists
      ? conversation
      : null,
  listByCharacterId: async () => [],
  listByCharacterIds: async () => [],
  existsByAssetId: async () => false,
  list: async () => [],
  create: async (c) => c,
  update: async (c) => c,
  updateSettings: async (_id, _s) => ({} as never),
  clearProviderInstanceId: vi.fn(),
})

const buildMessageRepo = (count: number, contentLength = 0): MessageRepository => ({
  findById: async () => null,
  findByConversationId: async () =>
    Array.from({ length: count }, (_, i) => ({
      id: `msg-${i}`,
      conversationId: "conv-1",
      role: i % 2 === 0 ? "user" : "assistant",
      content: `${'x'.repeat(contentLength)}Message ${i}`,
      position: i,
    })) as never,
  findLastByConversationId: async () => null,
  create: async (m) => m,
  update: async (m) => m,
  deleteById: async () => {},
  deleteAfterPosition: async () => {},
  clearAlternatives: async () => {},
  findByIds: async () => [],
})

const buildCharacterRepo = (exists: boolean): CharacterRepository => ({
  findById: async () =>
    exists
      ? ({
          character: { id: "char-1" },
          currentVersion: {
            name: "TestChar",
            description: "A test character",
            subtitle: null,
            instructions: null,
            cards: [],
            greeting: "Hello!",
          },
        } as never)
      : null,
  findVersionById: async () =>
    exists
      ? ({
          id: "ver-1",
          characterId: "char-1",
        } as never)
      : null,
  list: async () => [],
  createWithFirstVersion: async (_c, _v) => ({} as never),
  update: async (c) => c,
  delete: async () => {},
  findVersionsByCharacterId: async () => [],
  findMaxVersionNumber: async () => 0,
  saveVersion: async (v) => v,
  updateProfileImageAssetId: async () => {},
})

const memoryNow = new Date("2026-11-06T12:00:00.000Z")

const buildMemoryRepo = (count: number): MemoryRepository =>
  ({
    findById: async () => null,
    findByIds: async () => [],
    findByConversationId: async () =>
    Array.from({ length: count }, (_, i) =>
      Memory.reconstruct({
        id: `mem-${i}`,
        conversationId: "conv-1",
        actor: `Actor${i}`,
        title: `Memory ${i}`,
        description: `Description ${i}`,
        // The chat retrieval must include these by signal (priority >= 8).
        priority: 9,
        type: "fact",
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: memoryNow,
        updatedAt: memoryNow,
      }),
    ),
  create: async (m) => m,
  update: async (m) => m,
  deleteById: async () => {},
  }) as MemoryRepository

const buildMemoryRepoFrom = (memories: Memory[]): MemoryRepository =>
  ({
    findById: async () => null,
    findByIds: async () => memories,
    findByConversationId: async () => memories,
    create: async (m) => m,
    update: async (m) => m,
    deleteById: async () => {},
  }) as MemoryRepository

const aria = PlayerCharacter.reconstruct({
  id: "pc-1",
  name: "Aria",
  description: "Una exploradora curiosa.",
  createdAt: memoryNow,
  updatedAt: memoryNow,
})

const buildPlayerCharacterRepo = (
  playerCharacter: PlayerCharacter | null,
): PlayerCharacterRepository => ({
  findById: async (id) =>
    playerCharacter && playerCharacter.id === id ? playerCharacter : null,
  list: async () => (playerCharacter ? [playerCharacter] : []),
  create: async (item) => item,
  update: async (item) => item,
  delete: async () => {},
})

const buildSummaryRepo = (hasLatest: boolean): SummaryRepository => ({
  findById: async () => null,
  findByConversationId: async () => [],
  findLatestByConversationId: async () =>
    hasLatest
      ? ({
          id: "sum-prev",
          conversationId: "conv-1",
          content: "Previous summary content",
          firstMessageId: "msg-0",
          lastMessageId: "msg-5",
          model: null,
          provider: null,
          createdAt: new Date(),
          editedAt: null,
        } as never)
      : null,
  create: async (s) => s,
  update: async (s) => s,
  deleteById: async () => {},
  deleteByIds: async () => {},
})

let capturedContext: PromptContext | null = null
let capturedContexts: PromptContext[] = []
let capturedOptions: Array<{ maxTokens?: number }> = []

const buildCapturingAdapter = (): ProviderPort => ({
  generateStreaming: async function* (
    context: PromptContext,
    options?: { maxTokens?: number },
  ) {
    capturedContext = context
    capturedContexts.push(context)
    capturedOptions.push(options ?? {})
    yield { content: "Generated summary content." }
  },
  validateConnection: async () => ({ ok: true } as never),
  listModels: async () => ({ models: [], manualEntryRequired: false }),
})

const buildStreamingAdapter = (): ProviderPort => ({
  generateStreaming: async function* () {
    yield { content: "Generated summary content." }
  },
  validateConnection: async () => ({ ok: true } as never),
  listModels: async () => ({ models: [], manualEntryRequired: false }),
})

const buildProviderRegistry = (capture?: boolean): ProviderRegistry => ({
  listRegistered: () => ["ollama"],
  getAdapter: async () => capture ? buildCapturingAdapter() : buildStreamingAdapter(),
  createAdapter: () => capture ? buildCapturingAdapter() : buildStreamingAdapter(),
})

const buildLogger = (): Logger => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: () => buildLogger(),
})

const buildDefaultProvider = (): GetDefaultProviderUseCase =>
  new (class extends GetDefaultProviderUseCase {
    constructor() {
      super({} as never, {} as never)
    }
    async execute(): Promise<DefaultProviderConfig> {
      return { provider: "ollama", providerInstanceId: null, models: { ollama: "llama3" } }
    }
  })()

function buildProviderInstanceRepo(_hasInstance: boolean): ProviderInstanceRepository {
  return {
    list: async () => [],
    findById: async () => null,
    create: async (_input) => ({
      id: "inst-1",
      kind: "ollama",
      name: "test",
      url: "http://localhost:11434",
      hasApiKey: false,
      apiKey: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    update: async (_id, _input) => ({}) as never,
    delete: async () => {},
  }
}

const buildUseCase = (
  convExists: boolean,
  msgCount: number,
  charExists: boolean,
  memCount: number,
  hasPrevSummary: boolean,
  capture?: boolean,
  contentLength = 0,
  conversation?: Conversation,
  memoryRepo?: MemoryRepository,
  playerCharacterRepo?: PlayerCharacterRepository,
  retrieval?: GenerateSummaryRetrievalDeps,
  tokenCounter?: unknown,
): GenerateSummaryUseCase => {
  const messageRepo = buildMessageRepo(msgCount, contentLength)
  const deps: GenerateSummaryDeps = {
    playerCharacterRepository: playerCharacterRepo ?? buildPlayerCharacterRepo(null),
    retrieval,
    tokenCounter: tokenCounter as never,
  }
  return new GenerateSummaryUseCase(
    buildConversationRepo(convExists, conversation),
    messageRepo,
    buildMessageHistoryRepository(
      (conversationId) => messageRepo.findByConversationId(conversationId),
      async (id) => {
        const index = Number(id.replace(/^msg-/, ""))
        return Number.isNaN(index) ? null : index
      },
    ),
    buildCharacterRepo(charExists),
    memoryRepo ?? buildMemoryRepo(memCount),
    buildSummaryRepo(hasPrevSummary),
    buildProviderRegistry(capture),
    buildDefaultProvider(),
    buildProviderInstanceRepo(false),
    buildLogger(),
    deps,
  )
}

describe("GenerateSummaryUseCase", () => {
  it("generates a summary when there are messages", async () => {
    const useCase = buildUseCase(true, 10, true, 0, false)
    const result = await useCase.execute("conv-1")
    expect(result.summary).toBeDefined()
    expect(result.summary!.content).toBe("Generated summary content.")
    expect(result.summary!.conversationId).toBe("conv-1")
  })

  it("returns error when conversation not found", async () => {
    const useCase = buildUseCase(false, 10, true, 0, false)
    const result = await useCase.execute("conv-1")
    expect(result.error).toBeDefined()
    expect(result.error!.code).toBe("CONVERSATION_NOT_FOUND")
  })

  it("returns error when no messages exist", async () => {
    const useCase = buildUseCase(true, 0, true, 0, false)
    const result = await useCase.execute("conv-1")
    expect(result.error).toBeDefined()
    expect(result.error!.code).toBe("NO_MESSAGES")
  })

  it("mantiene el primer mensaje del resumen acumulativo", async () => {
    const useCase = buildUseCase(true, 10, true, 0, true)
    const result = await useCase.execute("conv-1")
    expect(result.summary).toBeDefined()
    expect(result.summary!.firstMessageId).toBe("msg-0")
  })

  it("resume los mensajes antiguos y deja los recientes sin resumir", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, false, true)
    await useCase.execute("conv-1", { locale: "es" })
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.messages.length).toBe(1)
    expect(capturedContext!.messages[0].role).toBe("user")
    expect(capturedContext!.messages[0].content).toContain("[Usuario]: Message 0")
    expect(capturedContext!.messages[0].content).toContain("[Asistente (TestChar)]: Message 7")
    expect(capturedContext!.messages[0].content).not.toContain("Message 8")
    expect(capturedContext!.messages[0].content).not.toContain("Message 9")
  })

  it("incluye el resumen anterior como par user/assistant previo", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, true, true)
    await useCase.execute("conv-1", { locale: "es" })
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.messages.length).toBe(3)
    expect(capturedContext!.messages[0].role).toBe("user")
    expect(capturedContext!.messages[0].content).toBe("Genera una síntesis narrativa acumulativa de la conversación anterior.")
    expect(capturedContext!.messages[1].role).toBe("assistant")
    expect(capturedContext!.messages[1].content).toBe("Previous summary content")
    expect(capturedContext!.messages[2].role).toBe("user")
    expect(capturedContext!.messages[2].content).toContain("[Usuario]: Message 6")
    expect(capturedContext!.messages[2].content).toContain("[Asistente (TestChar)]: Message 7")
    expect(capturedContext!.messages[2].content).not.toContain("Message 8")
  })

  it("respeta el límite de compactación", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, false, true)
    const result = await useCase.execute("conv-1", {
      locale: "es",
      upToMessageId: "msg-3",
      maxTokens: 512,
    })

    expect(result.summary).toBeDefined()
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.messages[0].content).toContain("[Usuario]: Message 0")
    expect(capturedContext!.messages[0].content).toContain("[Asistente (TestChar)]: Message 3")
    expect(capturedContext!.messages[0].content).not.toContain("Message 4")
  })

  it("divide la transcripción en trozos cuando no cabe en una llamada", async () => {
    capturedContexts = []
    const useCase = buildUseCase(true, 6, true, 0, false, true, 2_000)
    await useCase.execute("conv-1", { locale: "es" })

    expect(capturedContexts.length).toBeGreaterThan(1)
    expect(capturedContexts[0].messages[0].content).toContain("Message 0")
    expect(capturedContexts[0].messages[0].content).not.toContain("Message 4")
  })

  it("incluye la memoria dinámica en el system prompt cuando hay memorias", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 2, false, true)
    await useCase.execute("conv-1", { locale: "es" })
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.systemPrompt).toContain("## Memoria dinámica")
    expect(capturedContext!.systemPrompt).toContain("Actor0")
    expect(capturedContext!.systemPrompt).toContain("Memory 1")
  })

  it("incluye al personaje jugador en los mainActors del resumen", async () => {
    capturedContext = null
    const conversation = buildConversationEntity({
      contextWindow: 8_000,
      contextPolicy: "balanced",
      playerCharacterId: "pc-1",
    })
    const ariaMemory = Memory.reconstruct({
      id: "mem-aria",
      conversationId: "conv-1",
      actor: "Aria",
      title: "Exploradora",
      description: "Guía al grupo por el bosque.",
      priority: 5,
      type: "fact",
      createdBy: "assistant",
      updatedBy: "system",
      createdAt: memoryNow,
      updatedAt: memoryNow,
    })

    await buildUseCase(
      true,
      10,
      true,
      0,
      false,
      true,
      0,
      conversation,
      buildMemoryRepoFrom([ariaMemory]),
      buildPlayerCharacterRepo(aria),
    ).execute("conv-1", { locale: "es" })

    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.systemPrompt).toContain("[mem-aria]")
  })

  it("usa la última intervención user del rango resumido como consulta híbrida", async () => {
    capturedContext = null
    const conversation = buildConversationEntity({
      contextWindow: 8_000,
      contextPolicy: "balanced",
      playerCharacterId: "pc-1",
    })
    const sentinel = Memory.reconstruct({
      id: "mem-hybrid",
      conversationId: "conv-1",
      actor: "Aria",
      title: "Centinela",
      description: "Coincide con la consulta.",
      priority: 9,
      type: "fact",
      createdBy: "assistant",
      updatedBy: "system",
      createdAt: memoryNow,
      updatedAt: memoryNow,
    })
    let capturedInput: MemoryHybridRetrievalInput | undefined
    const retrieve = vi.fn(async (input: MemoryHybridRetrievalInput) => {
      capturedInput = input
      return {
        memories: [sentinel],
        selection: [
          { id: sentinel.id, included: true, score: 1, reason: "hybrid" },
        ],
        tokens: 12,
        budget: input.budget ?? 0,
      }
    })
    const retrieval: GenerateSummaryRetrievalDeps = {
      memoryHybridRetrieval: {
        retrieve,
      } as unknown as MemoryHybridRetrievalService,
      resolveEmbeddingConfig: async () => ({
        provider: "ollama",
        providerInstanceId: null,
        model: "fake-embed",
        dimension: 3,
      }),
    }

    await buildUseCase(
      true,
      10,
      true,
      0,
      false,
      true,
      0,
      conversation,
      buildMemoryRepoFrom([]),
      buildPlayerCharacterRepo(aria),
      retrieval,
    ).execute("conv-1", { locale: "es", upToMessageId: "msg-8" })

    expect(retrieve).toHaveBeenCalledTimes(1)
    expect(capturedInput).toBeDefined()
    expect(capturedInput!.pendingMessage).toBe("Message 8")
    expect(capturedInput!.budget).toBe(960)
    expect(capturedInput!.mainActors).toEqual(
      expect.arrayContaining(["TestChar", "Aria"]),
    )
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.systemPrompt).toContain("[mem-hybrid]")
  })

  it("omite la memoria dinámica del system prompt cuando no hay memorias", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, false, true)
    await useCase.execute("conv-1", { locale: "es" })
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.systemPrompt).not.toContain("## Memoria dinámica")
  })

  it("omite el resumen anterior cuando es la primera generación", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, false, true)
    await useCase.execute("conv-1", { locale: "es" })
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.messages.length).toBe(1)
    expect(capturedContext!.messages[0].content).toContain("[Usuario]: Message 0")
  })

  it("la transcripción refuerza NO responder en personaje y usa etiquetas", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, false, true)
    await useCase.execute("conv-1", { locale: "es" })
    const content = capturedContext!.messages[0].content
    expect(content).toContain("NO respondas en personaje como TestChar")
    expect(content).toContain("NO generes una respuesta al chat")
    expect(content).toContain("Tu ÚNICA tarea es analizar esta transcripción")
    expect(content).toContain("Ahora genera el resumen solicitado")
    expect(content).toContain("---")
  })

  it("construye el prompt del resumen en el idioma de la interfaz", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, false, true)
    await useCase.execute("conv-1", { locale: "en" })
    expect(capturedContext).not.toBeNull()
    expect(capturedContext!.systemPrompt).toContain(
      "roleplay summary assistant",
    )
    expect(capturedContext!.systemPrompt).toContain(
      "language of the conversation transcript",
    )
    expect(capturedContext!.messages[0].content).toContain("[User]: Message 0")
    expect(capturedContext!.messages[0].content).toContain(
      "[Assistant (TestChar)]: Message 1",
    )
  })

  it("chunks with the raw context window even when a working window exists", async () => {
    const withWorking = buildConversationEntity({ workingWindow: 5_735 })
    expect(withWorking.workingWindow).toBe(5_735)

    capturedContexts = []
    await buildUseCase(
      true,
      6,
      true,
      0,
      false,
      true,
      2_000,
      withWorking,
    ).execute("conv-1", { locale: "es" })
    const withWorkingChunks = capturedContexts.length

    capturedContexts = []
    await buildUseCase(
      true,
      6,
      true,
      0,
      false,
      true,
      2_000,
      buildConversationEntity(),
    ).execute("conv-1", { locale: "es" })

    expect(withWorkingChunks).toBeGreaterThan(1)
    expect(capturedContexts.length).toBe(withWorkingChunks)
  })

  it.each([
    ["fast", 128],
    ["balanced", 256],
    ["deep", 375],
  ] as const)(
    "uses the %s summaryOutputBudget as the output limit",
    async (policy, expectedMaxTokens) => {
      capturedOptions = []
      const conversation = buildConversationEntity({
        contextWindow: 2_500,
        contextPolicy: policy,
      })

      await buildUseCase(
        true,
        10,
        true,
        0,
        false,
        true,
        0,
        conversation,
      ).execute("conv-1", { locale: "es" })

      expect(capturedOptions).toHaveLength(1)
      expect(capturedOptions[0].maxTokens).toBe(expectedMaxTokens)
    },
  )

  it("honors summaryOutputOverride and summaryMemoryOverride from the plan", async () => {
    capturedOptions = []
    let capturedInput: MemoryHybridRetrievalInput | undefined
    const retrieve = vi.fn(async (input: MemoryHybridRetrievalInput) => {
      capturedInput = input
      return {
        memories: [],
        selection: [],
        tokens: 0,
        budget: input.budget ?? 0,
      }
    })
    const retrieval: GenerateSummaryRetrievalDeps = {
      memoryHybridRetrieval: {
        retrieve,
      } as unknown as MemoryHybridRetrievalService,
      resolveEmbeddingConfig: async () => ({
        provider: "ollama",
        providerInstanceId: null,
        model: "fake-embed",
        dimension: 3,
      }),
    }
    const conversation = buildConversationEntity({
      contextWindow: 8_000,
      contextPolicy: "balanced",
      summaryOutputOverride: 456,
      summaryMemoryOverride: 333,
    })

    await buildUseCase(
      true,
      10,
      true,
      5,
      false,
      true,
      0,
      conversation,
      buildMemoryRepo(5),
      undefined,
      retrieval,
    ).execute("conv-1", { locale: "es" })

    expect(capturedOptions).toHaveLength(1)
    expect(capturedOptions[0].maxTokens).toBe(456)
    expect(capturedInput?.budget).toBe(333)
  })

  it("caps the summary memory section and uses the same retrieval as the chat", async () => {
    capturedContext = null
    const conversation = buildConversationEntity({
      contextWindow: 8_000,
      contextPolicy: "balanced",
    })
    const signalMemories = Array.from({ length: 9 }, (_, index) =>
      Memory.reconstruct({
        id: `mem-${String(index).padStart(2, "0")}`,
        conversationId: "conv-1",
        actor: "Nadie",
        title: `Recuerdo ${index}`,
        description: "Detalle largo que ocupa tokens en el prompt. ".repeat(6),
        priority: 9,
        type: "fact",
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: memoryNow,
        updatedAt: memoryNow,
      }),
    )
    // Prompt-eligible (priority 5 > decay threshold) but without any lexical
    // signal: not principal actor, no keyword, not a thread, priority < 8.
    // The chat retrieval leaves it out, so the summary prompt must too.
    const noSignalMemory = Memory.reconstruct({
      id: "mem-no-signal",
      conversationId: "conv-1",
      actor: "Nadie",
      title: "Dato",
      description: "Sin relación.",
      priority: 5,
      type: "fact",
      createdBy: "assistant",
      updatedBy: "system",
      createdAt: memoryNow,
      updatedAt: memoryNow,
    })
    const memories = [...signalMemories, noSignalMemory]
    const memoryRepo = buildMemoryRepoFrom(memories)

    const expected = selectMemoriesForPrompt({
      conversation,
      memories,
      messages: [],
      pendingMessage: "",
      mainActors: [],
    })

    expect(expected.budget).toBe(960)
    expect(expected.memories.length).toBeLessThan(memories.length)
    expect(expected.tokens).toBeLessThanOrEqual(expected.budget)
    expect(
      expected.selection.find((entry) => entry.id === noSignalMemory.id),
    ).toMatchObject({ included: false, reason: "not-relevant" })
    expect(expected.memories.map((memory) => memory.id)).not.toContain(
      noSignalMemory.id,
    )

    await buildUseCase(
      true,
      10,
      true,
      memories.length,
      false,
      true,
      0,
      conversation,
      memoryRepo,
    ).execute("conv-1", { locale: "es" })

    expect(capturedContext).not.toBeNull()
    const systemPrompt = capturedContext!.systemPrompt
    expect(systemPrompt).not.toContain(`[${noSignalMemory.id}]`)
    const includedIds = new Set(
      expected.memories.map((memory) => memory.id),
    )
    for (const memory of memories) {
      if (includedIds.has(memory.id)) {
        expect(systemPrompt).toContain(`[${memory.id}]`)
      } else {
        expect(systemPrompt).not.toContain(`[${memory.id}]`)
      }
    }
  })

  it("keeps the transcript budget free of a second reply reserve", async () => {
    capturedContexts = []
    const conversation = buildConversationEntity({
      contextWindow: 4_000,
      maxTokens: 2_048,
      contextPolicy: "balanced",
      workingWindow: 1_900,
    })

    await buildUseCase(
      true,
      6,
      true,
      0,
      false,
      true,
      2_000,
      conversation,
    ).execute("conv-1", { locale: "es" })

    // 4000 - 400 (balanced summaryOutput) - 1536 reserve = 2064 tokens per
    // chunk; each 2009-char message is 739 tokens, so four summarized messages
    // travel in two calls. Subtracting the chat reserve again would force one
    // message per call.
    expect(capturedContexts).toHaveLength(2)
    expect(estimateTextTokens(capturedContexts[0]!.systemPrompt)).toBeLessThan(
      4_000,
    )
  })

  it("S139-SUM-1: chunks with the injected counter and passes tools: undefined", async () => {
    const conversation = buildConversationEntity({
      contextWindow: 4_000,
      maxTokens: 2_048,
      contextPolicy: "balanced",
    })
    const countText = vi.fn((text: string) => text.length)
    const countPrompt = vi.fn(() => 5_000)
    const counter = createFakeTokenCounter(
      createFakeBoundTokenCounter({ countText, countPrompt }),
    )

    capturedContexts = []
    await buildUseCase(
      true,
      6,
      true,
      0,
      false,
      true,
      2_000,
      conversation,
      undefined,
      undefined,
      undefined,
      counter,
    ).execute("conv-1", { locale: "es" })

    // The 1-char tokenizer makes each 2000-char message cost more than the
    // 2064-token budget, so the four summarized messages need four calls.
    // The legacy heuristic packed two per call.
    expect(capturedContexts).toHaveLength(4)
    expect(countText).toHaveBeenCalled()
    for (const call of countPrompt.mock.calls) {
      expect((call as unknown[])[2]).toBeUndefined()
    }
  })
})

const chunkMessageNow = new Date("2026-12-06T12:00:00.000Z")

const buildChunkMessage = (
  index: number,
  content: string,
): Message =>
  Message.create({
    id: `chunk-msg-${index}`,
    conversationId: "conv-1",
    role: index % 2 === 0 ? "user" : "assistant",
    content,
    position: index,
    alternatives: [],
    alternativesCursor: 0,
    createdAt: chunkMessageNow,
    editedAt: null,
  })

/** Short, ~2k Latin, CJK, emoji, code and one message over every budget. */
const buildChunkCorpus = (): Message[] => {
  const contents = [
    "Hola.",
    "Escena larga con detalles. ".repeat(75),
    "龙在森林里飞翔。".repeat(55),
    "😀🐉".repeat(120),
    "const value = compute(42);\n".repeat(45),
    "Fin.",
    "x".repeat(3_000),
  ]

  return contents.map((content, index) => buildChunkMessage(index, content))
}

/**
 * S140-N3: literal copy of the greedy implementation before the refactor. It is
 * the reference for the equivalence test and must not be "improved": the same
 * additive cost (`countText`/`estimateTextTokens` + 2) and the same
 * single-message rule (an over-budget message is included anyway).
 */
const localGreedySplitIntoChunks = (
  messages: Message[],
  characterName: string,
  locale: Locale,
  budget: number,
  counter?: BoundTokenCounter,
): Message[][] => {
  const tr = (key: string, values?: TranslationParams) =>
    translate(locale, key, values)
  const chunks: Message[][] = []
  let current: Message[] = []
  let currentTokens = 0

  for (const message of messages) {
    const role =
      message.role === "user"
        ? tr("summaryPrompt.userLabel")
        : tr("summaryPrompt.assistantLabel", { name: characterName })
    const text = `[${role}]: ${message.content}`
    const cost = (counter ? counter.countText(text) : estimateTextTokens(text)) + 2
    const next = [...current, message]
    const promptOverBudget = counter
      ? counter.countPrompt(
          "",
          next.map((item) => ({ role: item.role, content: item.content })),
          undefined,
        ) > budget
      : false
    if (current.length > 0 && (currentTokens + cost > budget || promptOverBudget)) {
      chunks.push(current)
      current = []
      currentTokens = 0
    }
    current.push(message)
    currentTokens += cost
  }

  if (current.length > 0) chunks.push(current)
  return chunks
}

const exactChunkCounter = (): BoundTokenCounter =>
  createFakeBoundTokenCounter({
    countText: (text) => text.length,
  }) as unknown as BoundTokenCounter

const legacyChunkCounter = (): BoundTokenCounter =>
  createLegacyBoundTokenCounter() as unknown as BoundTokenCounter

describe("S148 generate-summary message RAG isolation", () => {
  it("PCT3: the summary prompt never includes recalled message RAG fragments", async () => {
    capturedContext = null
    const useCase = buildUseCase(true, 10, true, 0, false, true)

    await useCase.execute("conv-1", { locale: "en" })

    expect(capturedContext).not.toBeNull()
    const systemPrompt = capturedContext!.systemPrompt
    expect(systemPrompt).not.toContain(translate("en", "chat.messageRagSection"))
    expect(systemPrompt).not.toContain(translate("en", "prompt.messageRagHint"))
    expect(systemPrompt).not.toContain("recalled")
  })
})

describe("S140-N3 splitIntoChunks", () => {
  it.each([
    ["exact", exactChunkCounter],
    ["legacy", legacyChunkCounter],
  ] as const)(
    "S140-N3-EQ: the %s counter keeps the greedy chunk boundaries",
    (_name, makeCounter) => {
      const corpus = buildChunkCorpus()

      for (const budget of [512, 2_064, 4_000]) {
        const counter = makeCounter()
        const actual = splitIntoChunks(corpus, "TestChar", "es", budget, counter)
        const expected = localGreedySplitIntoChunks(
          corpus,
          "TestChar",
          "es",
          budget,
          counter,
        )

        expect(actual, `budget ${budget}`).toEqual(expected)
      }
    },
  )

  it("S140-N3-EQ: the no-counter path keeps the greedy chunk boundaries", () => {
    const corpus = buildChunkCorpus()

    for (const budget of [512, 2_064, 4_000]) {
      expect(splitIntoChunks(corpus, "TestChar", "es", budget)).toEqual(
        localGreedySplitIntoChunks(corpus, "TestChar", "es", budget),
      )
    }
  })

  it("S140-N3-EQ: keeps a single over-budget message as its own chunk", () => {
    const oversized = buildChunkMessage(0, "x".repeat(3_000))

    for (const makeCounter of [exactChunkCounter, legacyChunkCounter]) {
      const chunks = splitIntoChunks(
        [oversized],
        "TestChar",
        "es",
        512,
        makeCounter(),
      )

      expect(chunks).toEqual([[oversized]])
    }
  })

  it("S141-N3-PROBE: the step===1 probe is not recounted", () => {
    const messages = [buildChunkMessage(0, "a"), buildChunkMessage(1, "b")]
    const lengths: number[] = []
    const counter = createFakeBoundTokenCounter({
      countText: () => 0,
      countPrompt: (_systemPrompt, prefix) => {
        lengths.push(prefix.length)
        return prefix.length * 100
      },
    }) as unknown as BoundTokenCounter

    const chunks = splitIntoChunks(messages, "TestChar", "es", 150, counter)
    expect(chunks).toEqual([[messages[0]], [messages[1]]])
    expect(lengths).toEqual([1, 2]) // red now: [1, 2, 2]
  })

  it("S140-N3-PERF: accumulated countPrompt work stays inside O(n log n)", () => {
    const messages = Array.from({ length: 200 }, (_, index) =>
      buildChunkMessage(index, `Mensaje ${index}.`),
    )
    let accumulatedWork = 0
    const counter = createFakeBoundTokenCounter({
      countText: (text) => text.length,
      countPrompt: (_systemPrompt, prefix) => {
        // Work is measured in message units, not wall-clock time.
        accumulatedWork += prefix.length
        return prefix.length
      },
    }) as unknown as BoundTokenCounter

    const chunks = splitIntoChunks(
      messages,
      "TestChar",
      "es",
      100_000_000,
      counter,
    )

    expect(chunks).toHaveLength(1)
    expect(accumulatedWork).toBeGreaterThan(0)
    // The greedy baseline is ~n²/2 (20,100); the bound leaves room for the
    // exponential + binary search while still rejecting quadratic work.
    expect(accumulatedWork).toBeLessThan(
      4 * messages.length * Math.ceil(Math.log2(messages.length)),
    )
  })
})

/**
 * S140-N8: the optional tail moved into the `GenerateSummaryDeps` object, so
 * the old positional 13th argument (tokenCounter) no longer exists.
 */
function assertOldThirteenthArgumentIsGone() {
  // @ts-expect-error S140-N8: there is no positional 13th argument anymore
  const oldTokenCounter: ConstructorParameters<typeof GenerateSummaryUseCase>[12] = undefined
  return oldTokenCounter
}

void assertOldThirteenthArgumentIsGone
