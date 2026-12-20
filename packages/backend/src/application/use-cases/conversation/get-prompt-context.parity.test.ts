import { describe, it, expect, vi, type Mock } from "vitest"

import type { Logger } from "../../../domain/ports/logger.port"
import { Character } from "../../../domain/entities/character.entity"
import { CharacterVersion } from "../../../domain/entities/character-version.entity"
import {
  Conversation,
  type ConversationProps,
} from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type {
  MessageHistoryRepository,
  MessageRepository,
} from "../../../domain/ports/message.repository"
import type { PlayerCharacterRepository } from "../../../domain/ports/player-character.repository"
import type { PromptContextBuilder } from "../../../domain/ports/prompt-context-builder"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import { buildMessageHistoryRepository } from "../../../test-utils/message-history"
import { PromptContextBuilderImpl } from "../../../infrastructure/adapters/secondary/prompt-context-builder/prompt-context-builder.impl"
import { ConversationContextLoader } from "../../services/conversation-context-loader.service"
import { ContextCompiler } from "../../services/context-compiler.service"
import { ContextCompactionService } from "../../services/context-compaction.service"
import {
  ChatEngine,
  type ChatEngineDeps,
} from "../../services/chat-engine.service"
import { GetPromptContextUseCase } from "./get-prompt-context.use-case"

const now = new Date("2026-11-05T12:00:00.000Z")

const logger: Logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(),
}

const character = Character.create({
  id: "char-1",
  name: "Test Character",
  createdAt: now,
  updatedAt: now,
})

const version = CharacterVersion.create({
  id: "ver-1",
  characterId: "char-1",
  name: "Test Character",
  subtitle: null,
  profileImageAssetId: null,
  description: "A test character.",
  instructions: null,
  greeting: "Hello!",
  versionNumber: 1,
  createdAt: now,
  cards: [],
})

const buildMessage = (
  id: string,
  role: "user" | "assistant",
  content: string,
  position: number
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

const buildConversation = (overrides: Partial<ConversationProps> = {}) =>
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
    contextWindow: 8_000,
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
    ...overrides,
  })

interface Repos {
  conversationRepository: ConversationRepository
  characterRepository: CharacterRepository
  messageHistoryRepository: MessageHistoryRepository
  messageRepository: MessageRepository
  memoryRepository: MemoryRepository
  summaryRepository: SummaryRepository
  playerCharacterRepository: PlayerCharacterRepository
  lorebookRepository: {
    findVersionById: Mock
    findByCharacterId: Mock
  }
}

const buildRepos = (
  messages: Message[],
  conversation: Conversation = buildConversation(),
  options: {
    characterVersion?: CharacterVersion
    lorebookVersion?: unknown
    liveLorebook?: unknown
  } = {},
): Repos => {
  const byId = new Map(messages.map((m) => [m.id, m]))
  const findPositionById = async (id: string) => {
    const message = byId.get(id)
    return message ? message.position : null
  }

  return {
    conversationRepository: {
      create: async (c) => c,
      findById: async () => conversation,
      list: async () => [],
      listByCharacterId: async () => [],
      listByCharacterIds: async () => [],
      existsByAssetId: async () => false,
      update: async (c) => c,
      updateSettings: async (_id, _s) => conversation,
      clearProviderInstanceId: async () => {},
    },
    characterRepository: {
      createWithFirstVersion: async () => ({ character, version }),
      findById: async () => ({ character, currentVersion: version }),
      list: async () => [],
      update: async (c) => c,
      delete: async () => {},
      findVersionById: async () => options.characterVersion ?? version,
      findVersionsByCharacterId: async () => [],
      findMaxVersionNumber: async () => 0,
      saveVersion: async (v) => v,
      updateProfileImageAssetId: async () => {},
    },
    messageHistoryRepository: buildMessageHistoryRepository(
      () => messages,
      findPositionById
    ),
    messageRepository: {
      create: async (m) => m,
      findByConversationId: async () => messages,
      findById: async (id) => byId.get(id) ?? null,
      findByIds: async (ids) =>
        ids
          .map((id) => byId.get(id))
          .filter((message): message is Message => message !== undefined),
      findLastByConversationId: async () => messages.at(-1) ?? null,
      update: async (m) => m,
      deleteById: async () => {},
      deleteAfterPosition: async () => {},
      clearAlternatives: async () => {},
    },
    memoryRepository: {
      findById: async () => null,
      findByIds: async () => [],
      findByConversationId: async () => [],
      create: async (m) => m,
      update: async (m) => m,
      deleteById: async () => {},
    } as MemoryRepository,
    summaryRepository: {
      findById: async () => null,
      findByConversationId: async () => [],
      findLatestByConversationId: async () => null,
      create: async (s) => s,
      update: async (s) => s,
      deleteById: async () => {},
      deleteByIds: async () => {},
    },
    playerCharacterRepository: {
      findById: async () => null,
      list: async () => [],
      create: async (pc) => pc,
      update: async (pc) => pc,
      delete: async () => {},
    },
    lorebookRepository: {
      findVersionById: vi.fn(async () => options.lorebookVersion ?? null),
      findByCharacterId: vi.fn(async () => options.liveLorebook ?? null),
    },
  }
}

const exactLengthBuilder = (systemLength: number): PromptContextBuilder => ({
  build: async (params) => ({
    systemPrompt: "s".repeat(systemLength),
    messages: params.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
  }),
  buildWithSections: async (params) => ({
    context: {
      systemPrompt: "s".repeat(systemLength),
      messages: params.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    },
    sections: [],
  }),
})

const collect = async <T, R>(generator: AsyncGenerator<T, R>) => {
  let step = await generator.next()
  while (!step.done) step = await generator.next()
  return step.value
}

const buildEngineDeps = (
  messages: Message[],
  overrides: Partial<ChatEngineDeps> = {},
  reposOptions: {
    characterVersion?: CharacterVersion
    lorebookVersion?: unknown
    liveLorebook?: unknown
  } = {},
  loaderDeps: Record<string, unknown> = {},
): ChatEngineDeps => {
  const repos = buildRepos(messages, buildConversation(), reposOptions)
  const builder = new PromptContextBuilderImpl()
  const loader = new ConversationContextLoader({
    ...repos,
    ...loaderDeps,
  } as never)
  const compiler = new ContextCompiler(builder)
  const contextCompaction = new ContextCompactionService(
    builder,
    {
      execute: vi.fn(async () => ({
        error: { code: "NO_MESSAGES", message: "stub" },
      })),
    } as never,
    logger
  )

  return {
    messageRepository: repos.messageRepository,
    messageHistoryRepository: repos.messageHistoryRepository,
    characterRepository: repos.characterRepository,
    memoryRepository: repos.memoryRepository,
    memoryChangeProposalRepository: {
      create: async (proposal) => proposal,
      createMany: async () => {},
      findById: async () => null,
      findPendingByConversationId: async () => [],
      findByConversationId: async () => [],
      update: async (proposal) => proposal,
      markProcessed: async () => {},
      discardPendingByConversationId: async () => {},
    },
    summaryRepository: repos.summaryRepository,
    playerCharacterRepository: repos.playerCharacterRepository,
    promptContextBuilder: builder,
    contextCompaction,
    contextLoader: loader,
    contextCompiler: compiler,
    providerRegistry: {
      listRegistered: () => ["ollama"],
      getAdapter: async () =>
        ({ validateConnection: async () => "available" }) as never,
      createAdapter: () =>
        ({ validateConnection: async () => "available" }) as never,
    },
    providerInstanceRepository: {
      list: async () => [],
      findById: async () => null,
      create: async () => ({}) as never,
      update: async () => ({}) as never,
      delete: async () => {},
    },
    getDefaultProvider: {
      execute: async () => ({
        provider: null,
        providerInstanceId: null,
        models: {},
      }),
    } as never,
    applyAllMemoryChanges: { execute: async () => [] } as never,
    generateConversationTitle: {
      execute: async () => ({ title: "Title", titleSource: "auto" }),
    } as never,
    logger,
    ...overrides,
  }
}

describe("preview/send context parity", () => {
  it("produces the same systemPrompt, messages and manifest without compaction", async () => {
    const messages = [
      buildMessage("msg-1", "user", "Hello there", 1),
      buildMessage("msg-2", "assistant", "Hello! How can I help?", 2),
      buildMessage("msg-3", "user", "Tell me about the mountains.", 3),
    ]
    const repos = buildRepos(messages)
    const builder = new PromptContextBuilderImpl()
    const loader = new ConversationContextLoader(repos as never)
    const compiler = new ContextCompiler(builder)
    const contextCompaction = new ContextCompactionService(
      builder,
      { execute: vi.fn() } as never,
      logger
    )

    const useCase = new GetPromptContextUseCase(
      loader,
      compiler,
      contextCompaction
    )
    const preview = await useCase.execute("conv-1", undefined, "en")

    const engine = new ChatEngine(buildEngineDeps(messages))
    const send = await collect(
      engine.prepareContext({ conversation: buildConversation(), locale: "en" })
    )

    expect(send.ok).toBe(true)
    if (!send.ok) return

    expect(preview.systemPrompt).toBe(send.context.systemPrompt)
    expect(preview.messages).toEqual(send.context.messages)
    expect(preview.manifest).toBeDefined()
    expect(send.manifest).toBeDefined()
    expect(send.manifest).toEqual(preview.manifest)
  })

  it("marks needed=true and applied=false in the preview when above threshold", async () => {
    const messages = [
      buildMessage(
        "msg-1",
        "user",
        "A fairly long opening message to inflate the context.",
        1
      ),
      buildMessage(
        "msg-2",
        "assistant",
        "A long reply that also inflates the context further.",
        2
      ),
    ]
    // A tiny window forces the threshold to be crossed by the system prompt alone.
    const conversation = buildConversation({
      contextWindow: 400,
      compactionThreshold: 50,
      compactionThresholdExplicit: true,
    })
    const repos = buildRepos(messages, conversation)
    const builder = new PromptContextBuilderImpl()
    const loader = new ConversationContextLoader(repos as never)
    const compiler = new ContextCompiler(builder)
    const contextCompaction = new ContextCompactionService(
      builder,
      { execute: vi.fn() } as never,
      logger
    )

    const useCase = new GetPromptContextUseCase(
      loader,
      compiler,
      contextCompaction
    )
    const preview = await useCase.execute(conversation.id, undefined, "en")

    expect(preview.manifest).toBeDefined()
    expect(preview.manifest!.compaction).toEqual({
      needed: true,
      applied: false,
      threshold: 50,
      explicit: true,
    })
  })
})

describe("preview/manifest parity with a versioned lorebook", () => {
  it("uses the linked lorebook version in both paths and exposes its metadata", async () => {
    const linkedVersion = CharacterVersion.create({
      id: "ver-lb",
      characterId: "char-1",
      name: "Test Character",
      subtitle: null,
      profileImageAssetId: null,
      description: "A test character.",
      instructions: null,
      greeting: "Hello!",
      versionNumber: 1,
      createdAt: now,
      cards: [],
      lorebookVersionId: "lv-1",
    } as never)
    const conversation = buildConversation({ versionId: "ver-lb" })
    const messages = [
      buildMessage("msg-1", "user", "Tell me about the dragon", 1),
    ]
    const lorebookVersion = {
      id: "lv-1",
      lorebookId: "book-1",
      versionNumber: 2,
      name: "Forest lore",
      description: "Facts about the forest",
      scanDepth: 4,
      tokenBudget: 400,
      recursiveScanning: false,
      entriesJson: JSON.stringify([
        { id: "entry-1", keys: ["dragon"], content: "Linked v1 lore." },
      ]),
      sourceKey: "a".repeat(64),
      createdAt: now,
    }
    const liveLorebook = {
      book: {
        id: "book-1",
        name: "Forest lore",
        scanDepth: 4,
        tokenBudget: 400,
        recursiveScanning: false,
      },
      entries: [
        { id: "entry-live", keys: ["dragon"], content: "Live v2 lore." },
      ],
    }
    const repos = buildRepos(messages, conversation, {
      characterVersion: linkedVersion,
      lorebookVersion,
      liveLorebook,
    })
    const builder = new PromptContextBuilderImpl()
    const loader = new ConversationContextLoader(repos as never)
    const compiler = new ContextCompiler(builder)
    const contextCompaction = new ContextCompactionService(
      builder,
      { execute: vi.fn() } as never,
      logger,
    )
    const useCase = new GetPromptContextUseCase(
      loader,
      compiler,
      contextCompaction,
    )

    const preview = await useCase.execute("conv-1", undefined, "en")

    const engine = new ChatEngine(
      buildEngineDeps(messages, {}, {
        characterVersion: linkedVersion,
        lorebookVersion,
        liveLorebook,
      }),
    )
    const send = await collect(
      engine.prepareContext({ conversation, locale: "en" }),
    )

    expect(send.ok).toBe(true)
    if (!send.ok) return

    expect(repos.lorebookRepository.findVersionById).toHaveBeenCalledWith(
      "lv-1",
    )
    expect(repos.lorebookRepository.findByCharacterId).not.toHaveBeenCalled()
    expect(preview.systemPrompt).toBe(send.context.systemPrompt)
    expect(preview.manifest).toEqual(send.manifest)
    expect(preview.systemPrompt).toContain("Linked v1 lore.")
    expect(preview.systemPrompt).not.toContain("Live v2 lore.")
    expect(preview.manifest?.lorebook).toMatchObject({
      versionNumber: 2,
      sourceKey: "a".repeat(64),
    })
  })
})

describe("preview/manifest parity with a working window", () => {
  it("reports the effective window without adding the reserve twice", async () => {
    // 110 system tokens + 39 * 114 + 44 = 4600 input tokens.
    const messages = [
      ...Array.from({ length: 39 }, (_, index) =>
        buildMessage(
          `msg-${index}`,
          index % 2 === 0 ? "user" : "assistant",
          "x".repeat(300),
          index
        )
      ),
      buildMessage("msg-39", "assistant", "x".repeat(108), 39),
    ]
    const conversation = buildConversation({
      contextWindow: 8_192,
      workingWindow: 5_735,
      maxTokens: 2_048,
    })
    const repos = buildRepos(messages, conversation)
    const builder = exactLengthBuilder(300)
    const loader = new ConversationContextLoader(repos as never)
    const compiler = new ContextCompiler(builder)
    const contextCompaction = {
      needsCompaction: async () => false,
    } as unknown as ContextCompactionService

    const useCase = new GetPromptContextUseCase(
      loader,
      compiler,
      contextCompaction
    )
    const preview = await useCase.execute("conv-1", undefined, "en")

    expect(preview.metadata.inputTokens).toBe(4_600)
    expect(preview.metadata.contextWindow).toBe(5_735)
    expect(preview.metadata.outputReserve).toBe(0)
    expect(preview.metadata.contextPercent).toBe(80)

    expect(preview.manifest).toBeDefined()
    const manifest = preview.manifest!
    expect(manifest.contextWindow).toBe(5_735)
    expect(manifest.outputReserve).toBe(0)
    expect(manifest.estimatedTotalTokens).toBe(manifest.estimatedInputTokens)
    expect(manifest.budget).toEqual({
      window: 5_735,
      outputReserve: 0,
      memory: 688,
      summaryOutput: 573,
      summaryMemory: 688,
      compactionThreshold: 80,
      compactionTarget: 60,
    })
    expect(manifest.compaction).toEqual({
      needed: false,
      applied: false,
      threshold: 80,
      explicit: false,
    })
  })
})

describe("S148 preview/send parity with recalled message excerpts", () => {
  const embeddingConfig = {
    provider: "ollama",
    providerInstanceId: null,
    model: "deterministic-embed",
    dimension: 8,
  }
  const makeRetrieval = (result: unknown) => ({
    retrieve: vi.fn(async () => result),
  })

  const recalledResult = () => ({
    excerpts: [
      {
        messageId: "msg-old-1",
        position: 2,
        role: "assistant" as const,
        chunkIndex: 0,
        text: "El dragón escupe fuego en el bosque.",
        score: 0.91,
      },
    ],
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
    tokens: 12,
    budget: 800,
  })

  it("PCT1: send and preview share the same recalled section and manifest", async () => {
    const messages = [
      buildMessage("msg-1", "user", "Hello there", 1),
      buildMessage("msg-2", "assistant", "Hello! How can I help?", 2),
      buildMessage("msg-3", "user", "Tell me about the dragon.", 3),
    ]
    const retrieval = makeRetrieval(recalledResult())
    const loaderDeps = {
      messageRagRetrieval: retrieval,
      resolveEmbeddingConfig: vi.fn(async () => embeddingConfig),
    }
    const repos = buildRepos(messages)
    const builder = new PromptContextBuilderImpl()
    const loader = new ConversationContextLoader({ ...repos, ...loaderDeps } as never)
    const compiler = new ContextCompiler(builder)
    const contextCompaction = new ContextCompactionService(
      builder,
      { execute: vi.fn() } as never,
      logger,
    )
    const useCase = new GetPromptContextUseCase(loader, compiler, contextCompaction)

    const preview = await useCase.execute("conv-1", undefined, "en")
    const engine = new ChatEngine(
      buildEngineDeps(messages, {}, {}, loaderDeps),
    )
    const send = await collect(
      engine.prepareContext({ conversation: buildConversation(), locale: "en" }),
    )

    expect(send.ok).toBe(true)
    if (!send.ok) return
    expect(preview.systemPrompt).toContain("El dragón escupe fuego en el bosque.")
    expect(send.context.systemPrompt).toContain(
      "El dragón escupe fuego en el bosque.",
    )
    expect(preview.systemPrompt).toBe(send.context.systemPrompt)
    expect(send.manifest).toEqual(preview.manifest)
    expect(preview.manifest?.messageRag).toMatchObject({
      enabled: true,
      recalled: 1,
      tokens: 12,
      budget: 800,
    })
    expect(preview.manifest?.sections.map((section) => section.id)).toContain(
      "recalled",
    )
  })

  it("PCT3: omits messageRag and recalled section when retrieval falls back", async () => {
    const messages = [
      buildMessage("msg-1", "user", "Hello there", 1),
      buildMessage("msg-2", "assistant", "Hello! How can I help?", 2),
    ]
    const loaderDeps = {
      messageRagRetrieval: makeRetrieval(null),
      resolveEmbeddingConfig: vi.fn(async () => embeddingConfig),
    }
    const repos = buildRepos(messages)
    const builder = new PromptContextBuilderImpl()
    const loader = new ConversationContextLoader({ ...repos, ...loaderDeps } as never)
    const compiler = new ContextCompiler(builder)
    const contextCompaction = new ContextCompactionService(
      builder,
      { execute: vi.fn() } as never,
      logger,
    )
    const useCase = new GetPromptContextUseCase(loader, compiler, contextCompaction)

    const preview = await useCase.execute("conv-1", undefined, "en")
    const engine = new ChatEngine(
      buildEngineDeps(messages, {}, {}, loaderDeps),
    )
    const send = await collect(
      engine.prepareContext({ conversation: buildConversation(), locale: "en" }),
    )

    expect(send.ok).toBe(true)
    if (!send.ok) return
    expect(preview.manifest).not.toHaveProperty("messageRag")
    expect(send.manifest).not.toHaveProperty("messageRag")
    expect(preview.manifest?.sections.map((section) => section.id)).not.toContain(
      "recalled",
    )
    expect(preview.systemPrompt).not.toContain("recalled")
    expect(send.context.systemPrompt).toBe(preview.systemPrompt)
    expect(send.manifest).toEqual(preview.manifest)
  })
})
