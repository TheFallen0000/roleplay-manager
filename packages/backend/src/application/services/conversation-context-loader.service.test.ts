import { createHash } from "node:crypto"

import { describe, it, expect, vi, afterEach, type Mock } from "vitest"

import { parseOoc } from "@workspace/shared/lib/ooc-parser"
import {
  MESSAGE_RAG_VERSION,
  chunkMessageText,
} from "@workspace/shared/lib/message-rag"

import {
  CharacterNotFoundError,
  CharacterVersionNotFoundError,
  ConversationNotFoundError,
} from "../../domain/errors"
import { Character } from "../../domain/entities/character.entity"
import { CharacterVersion } from "../../domain/entities/character-version.entity"
import {
  Conversation,
  type ConversationProps,
} from "../../domain/entities/conversation.entity"
import { Memory } from "../../domain/entities/memory.entity"
import { Message } from "../../domain/entities/message.entity"
import { Summary } from "../../domain/entities/summary.entity"
import { PlayerCharacter } from "../../domain/entities/player-character.entity"
import type { CharacterRepository } from "../../domain/ports/character.repository"
import type { ConversationRepository } from "../../domain/ports/conversation.repository"
import type { MemoryRepository } from "../../domain/ports/memory.repository"
import type {
  MessageHistoryRepository,
  MessageRepository,
} from "../../domain/ports/message.repository"
import type { PlayerCharacterRepository } from "../../domain/ports/player-character.repository"
import type { SummaryRepository } from "../../domain/ports/summary.repository"
import { buildMessageHistoryRepository } from "../../test-utils/message-history"
import {
  DETERMINISTIC_EMBEDDING_DIMENSION,
  DETERMINISTIC_EMBEDDING_MODEL,
  createDeferredEmbeddingProvider,
} from "../../test-utils/deterministic-embedding"
import { MemoryEmbeddingService } from "./embedding/memory-embedding.service"
import { MessageRagRetrievalService } from "./message-rag-retrieval.service"
import { ConversationContextLoader } from "./conversation-context-loader.service"
import { selectMemoriesForPrompt } from "./memory-retrieval.service"

const now = new Date("2026-11-05T12:00:00.000Z")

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

const conversation = Conversation.create({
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
})

const playerCharacter = PlayerCharacter.create({
  id: "pc-1",
  name: "Alice",
  description: "A curious explorer.",
  createdAt: now,
  updatedAt: now,
})

const buildMessage = (
  id: string,
  role: "user" | "assistant",
  content: string,
  position: number,
  createdAt = now
): Message =>
  Message.create({
    id,
    conversationId: "conv-1",
    role,
    content,
    position,
    alternatives: [],
    alternativesCursor: 0,
    createdAt,
    editedAt: null,
  })

const summary = Summary.reconstruct({
  id: "sum-1",
  conversationId: "conv-1",
  content: "Summary of the early conversation.",
  firstMessageId: "msg-0",
  lastMessageId: "msg-3",
  model: "llama3",
  provider: "ollama",
  createdAt: now,
  editedAt: null,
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

const lorebookVersion = (overrides: Record<string, unknown> = {}) => ({
  id: "lv-1",
  lorebookId: "book-1",
  versionNumber: 1,
  name: "Forest lore",
  description: "Facts about the forest",
  scanDepth: 4,
  tokenBudget: 400,
  recursiveScanning: false,
  entriesJson: JSON.stringify([
    {
      id: "entry-v1",
      keys: ["dragon"],
      content: "Lorebook v1 dragon lore.",
    },
  ]),
  sourceKey: "a".repeat(64),
  createdAt: now,
  ...overrides,
})

const liveLorebookV2 = {
  book: {
    id: "book-1",
    name: "Forest lore",
    scanDepth: 4,
    tokenBudget: 400,
    recursiveScanning: false,
  },
  entries: [
    {
      id: "entry-v2",
      keys: ["dragon"],
      content: "Lorebook v2 dragon lore.",
    },
  ],
}

const buildRepos = (overrides: {
  messages?: Message[]
  summary?: Summary | null
  memories?: Memory[]
  conversation?: Conversation | null
  version?: CharacterVersion | null
  character?: { character: Character; currentVersion: CharacterVersion } | null
  playerCharacter?: PlayerCharacter | null
  lorebookVersion?: unknown
  liveLorebook?: unknown
}): Repos => {
  const messages = overrides.messages ?? []
  const byId = new Map(messages.map((m) => [m.id, m]))

  const conversationRepository: ConversationRepository = {
    create: async (c) => c,
    findById: async () => overrides.conversation ?? conversation,
    list: async () => [],
    listByCharacterId: async () => [],
    listByCharacterIds: async () => [],
    existsByAssetId: async () => false,
    update: async (c) => c,
    updateSettings: async (_id, _s) => conversation,
    clearProviderInstanceId: async () => {},
  }

  const characterRepository: CharacterRepository = {
    createWithFirstVersion: async () => ({ character, version }),
    findById: async () =>
      overrides.character !== undefined
        ? overrides.character
        : { character, currentVersion: version },
    list: async () => [],
    update: async (c) => c,
    delete: async () => {},
    findVersionById: async () =>
      overrides.version !== undefined ? overrides.version : version,
    findVersionsByCharacterId: async () => [],
    findMaxVersionNumber: async () => 0,
    saveVersion: async (v) => v,
    updateProfileImageAssetId: async () => {},
  }

  const findPositionById = async (id: string) => {
    const message = byId.get(id)
    return message ? message.position : null
  }

  const messageHistoryRepository = buildMessageHistoryRepository(
    () => messages,
    findPositionById
  )

  const messageRepository: MessageRepository = {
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
  }

  const memoryRepository = {
    findById: async () => null,
    findByIds: async () => [],
    findByConversationId: async () => overrides.memories ?? [],
    create: async (m) => m,
    update: async (m) => m,
    deleteById: async () => {},
  } as MemoryRepository

  const summaryRepository: SummaryRepository = {
    findById: async () => overrides.summary ?? summary,
    findByConversationId: async () =>
      overrides.summary ? [overrides.summary] : [],
    findLatestByConversationId: async () => overrides.summary ?? summary,
    create: async (s) => s,
    update: async (s) => s,
    deleteById: async () => {},
    deleteByIds: async () => {},
  }

  const playerCharacterRepository: PlayerCharacterRepository = {
    findById: async () => overrides.playerCharacter ?? playerCharacter,
    list: async () => [],
    create: async (pc) => pc,
    update: async (pc) => pc,
    delete: async () => {},
  }

  const lorebookRepository = {
    findVersionById: vi.fn(async () => overrides.lorebookVersion ?? null),
    findByCharacterId: vi.fn(async () => overrides.liveLorebook ?? null),
  }

  return {
    conversationRepository,
    characterRepository,
    messageHistoryRepository,
    messageRepository,
    memoryRepository,
    summaryRepository,
    playerCharacterRepository,
    lorebookRepository,
  }
}

describe("ConversationContextLoader", () => {
  it("loads only messages after the summary boundary", async () => {
    const messages = [
      buildMessage("msg-0", "user", "before summary 0", 0),
      buildMessage("msg-1", "assistant", "before summary 1", 1),
      buildMessage("msg-2", "user", "before summary 2", 2),
      buildMessage("msg-3", "assistant", "last summarized", 3),
      buildMessage("msg-4", "user", "after summary", 4),
      buildMessage("msg-5", "assistant", "after summary 2", 5),
    ]
    const loader = new ConversationContextLoader(
      buildRepos({ messages, summary }) as never
    )
    const result = await loader.load({ conversationId: "conv-1" })

    expect(result.messagesAfterSummary.map((m) => m.id)).toEqual([
      "msg-4",
      "msg-5",
    ])
    expect(result.latestSummary?.id).toBe("sum-1")
  })

  it("appends pending messages, deduplicating ids already loaded", async () => {
    const messages = [buildMessage("msg-4", "user", "after summary", 4)]
    const pending = buildMessage("msg-5", "assistant", "pending reply", 5)
    const loader = new ConversationContextLoader(
      buildRepos({ messages, summary }) as never
    )
    const result = await loader.load({
      conversationId: "conv-1",
      pendingMessages: [messages[0], pending],
    })

    expect(result.pendingMessages.map((m) => m.id)).toEqual(["msg-5"])
    expect(result.messages.map((m) => m.id)).toEqual(["msg-4", "msg-5"])
  })

  it("excludes the requested message from the final list", async () => {
    const messages = [
      buildMessage("msg-4", "user", "after summary", 4),
      buildMessage("msg-5", "assistant", "being regenerated", 5),
      buildMessage("msg-6", "user", "latest", 6),
    ]
    const loader = new ConversationContextLoader(
      buildRepos({ messages, summary }) as never
    )
    const result = await loader.load({
      conversationId: "conv-1",
      excludeMessageId: "msg-5",
    })

    expect(result.excludedMessageId).toBe("msg-5")
    expect(result.messages.map((m) => m.id)).toEqual(["msg-4", "msg-6"])
  })

  it("filters decayed memories into promptMemories while keeping raw memories", async () => {
    const oldDate = new Date("2025-12-01T00:00:00.000Z")
    const messages = [
      buildMessage(
        "msg-1",
        "user",
        "turn one",
        1,
        new Date("2026-01-01T00:00:00.000Z")
      ),
      buildMessage(
        "msg-2",
        "assistant",
        "reply",
        2,
        new Date("2026-01-02T00:00:00.000Z")
      ),
      buildMessage(
        "msg-3",
        "user",
        "turn two",
        3,
        new Date("2026-01-03T00:00:00.000Z")
      ),
      buildMessage(
        "msg-4",
        "assistant",
        "reply",
        4,
        new Date("2026-01-04T00:00:00.000Z")
      ),
      buildMessage(
        "msg-5",
        "user",
        "turn three",
        5,
        new Date("2026-01-05T00:00:00.000Z")
      ),
    ]
    const decayedConversation = Conversation.create({
      ...conversationProps(),
      memoryDecayMode: "silent",
      memoryDecayThreshold: 5,
      memoryDecaySpeed: 2,
    })
    const memories = [
      Memory.reconstruct({
        id: "mem-fresh-high",
        conversationId: "conv-1",
        actor: "Test Character",
        title: "Fresh high priority",
        description: "Always eligible.",
        priority: 9,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: new Date("2026-01-08T00:00:00.000Z"),
      }),
      Memory.reconstruct({
        id: "mem-old-high",
        conversationId: "conv-1",
        actor: "Alice",
        title: "Old high priority",
        description: "Still eligible despite decay.",
        priority: 10,
        createdBy: "user",
        updatedBy: "system",
        createdAt: now,
        updatedAt: oldDate,
      }),
      Memory.reconstruct({
        id: "mem-old-low",
        conversationId: "conv-1",
        actor: "Alice",
        title: "Old low priority",
        description: "Decayed below the threshold.",
        priority: 6,
        createdBy: "user",
        updatedBy: "system",
        createdAt: now,
        updatedAt: oldDate,
      }),
    ]
    const repos = buildRepos({
      messages,
      memories,
      conversation: decayedConversation,
    })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({ conversationId: "conv-1" })

    expect(result.memories.map((m) => m.id)).toEqual([
      "mem-fresh-high",
      "mem-old-high",
      "mem-old-low",
    ])
    expect(result.promptMemories.map((m) => m.id)).toEqual([
      "mem-fresh-high",
      "mem-old-high",
    ])
  })

  it("selects prompt memories by relevance after resolving the main actors", async () => {
    const withPlayer = Conversation.create({
      ...conversationProps(),
      playerCharacterId: "pc-1",
    })
    const memories = [
      Memory.reconstruct({
        id: "mem-pending",
        conversationId: "conv-1",
        actor: "Lyra",
        title: "Misión",
        description: "Protege el bosque.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
      Memory.reconstruct({
        id: "mem-main-character",
        conversationId: "conv-1",
        actor: "Test Character",
        title: "Rutina",
        description: "Se levanta temprano.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
      Memory.reconstruct({
        id: "mem-main-player",
        conversationId: "conv-1",
        actor: "Alice",
        title: "Rutina",
        description: "Dibuja mapas.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
      Memory.reconstruct({
        id: "mem-noise",
        conversationId: "conv-1",
        actor: "Marcus",
        title: "Deuda",
        description: "Debe monedas.",
        priority: 7,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
      Memory.reconstruct({
        id: "mem-thread",
        conversationId: "conv-1",
        actor: "Selene",
        title: "Promesa",
        description: "Volverá en invierno.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "thread",
      }),
    ]
    const history = [
      buildMessage("msg-1", "user", "Buenos días.", 1),
      buildMessage("msg-2", "assistant", "Buenos días.", 2),
    ]
    const pending = buildMessage(
      "msg-3",
      "user",
      "Lyra pregunta por el bosque.",
      3,
    )
    const repos = buildRepos({
      messages: history,
      summary: null,
      memories,
      conversation: withPlayer,
    })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({
      conversationId: "conv-1",
      pendingMessages: [pending],
    })

    const ids = result.promptMemories.map((memory) => memory.id)
    expect(ids).toContain("mem-pending")
    expect(ids).toContain("mem-main-character")
    expect(ids).toContain("mem-main-player")
    expect(ids).toContain("mem-thread")
    expect(ids).not.toContain("mem-noise")

    expect(result.memorySelection.map((entry) => entry.id)).toEqual(
      memories.map((memory) => memory.id),
    )
    expect(
      result.memorySelection
        .filter((entry) => entry.included)
        .map((entry) => entry.id),
    ).toEqual(ids)
    expect(
      result.memorySelection.find((entry) => entry.id === "mem-noise"),
    ).toMatchObject({ included: false, reason: "not-relevant" })
    expect(
      result.memorySelection.find((entry) => entry.id === "mem-main-player"),
    ).toMatchObject({ included: true, reason: "actor" })
    expect(
      result.memorySelection.find((entry) => entry.id === "mem-thread"),
    ).toMatchObject({ included: true, reason: "thread" })
  })

  it("keeps the S136 memory selection bit-for-bit without embeddings", async () => {
    const memories = [
      Memory.reconstruct({
        id: "mem-actor",
        conversationId: "conv-1",
        actor: "Lyra",
        title: "Misión",
        description: "Protege el bosque.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
      Memory.reconstruct({
        id: "mem-keyword",
        conversationId: "conv-1",
        actor: "Nadie",
        title: "Observatorio de Cristal",
        description: "Un lugar antiguo.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
      Memory.reconstruct({
        id: "mem-thread",
        conversationId: "conv-1",
        actor: "Selene",
        title: "Promesa",
        description: "Volverá en invierno.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "thread",
      }),
      Memory.reconstruct({
        id: "mem-noise",
        conversationId: "conv-1",
        actor: "Marcus",
        title: "Deuda",
        description: "Debe monedas.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
    ]
    const history = [
      buildMessage("msg-1", "user", "Buenos días.", 1),
      buildMessage("msg-2", "assistant", "Buenos días.", 2),
    ]
    const pending = buildMessage(
      "msg-3",
      "user",
      "Lyra busca el Observatorio de Cristal.",
      3,
    )
    const repos = buildRepos({ messages: history, summary: null, memories })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({
      conversationId: "conv-1",
      pendingMessages: [pending],
    })
    const lexical = selectMemoriesForPrompt({
      conversation,
      memories,
      messages: history
        .filter((message) => message.role === "user")
        .map((message) => ({ role: "user", createdAt: message.createdAt })),
      pendingMessage: pending.content,
      mainActors: ["Test Character", "Alice"],
    })

    expect(result.memorySelection).toEqual(lexical.selection)
    expect(result.promptMemories.map((memory) => memory.id)).toEqual(
      lexical.memories.map((memory) => memory.id),
    )
    expect(result.memorySelection.every((entry) =>
      entry.reason !== "semantic" && entry.reason !== "hybrid",
    )).toBe(true)
  })

  it("uses the last history user message when there are no pending messages (regenerate)", async () => {
    const messages = [
      buildMessage("msg-3", "assistant", "Resumen de la escena.", 3),
      buildMessage("msg-4", "user", "Busco el observatorio.", 4),
      buildMessage("msg-5", "assistant", "La puerta está cerrada.", 5),
    ]
    const memories = [
      Memory.reconstruct({
        id: "mem-observatory",
        conversationId: "conv-1",
        actor: "Selene",
        title: "Observatorio de Cristal",
        description: "Un lugar antiguo en la montaña.",
        priority: 4,
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
        type: "fact",
      }),
    ]
    const repos = buildRepos({ messages, memories })
    const loader = new ConversationContextLoader(repos as never)

    // Regenerate: there is no pending message, only the persisted history.
    const result = await loader.load({ conversationId: "conv-1" })

    expect(
      result.promptMemories.map((memory) => memory.id),
    ).toContain("mem-observatory")
    expect(
      result.memorySelection.find((entry) => entry.id === "mem-observatory"),
    ).toMatchObject({ included: true, reason: "keyword" })
  })

  it("resolves the player character when the conversation references one", async () => {
    const withPlayer = Conversation.create({
      ...conversationProps(),
      playerCharacterId: "pc-1",
    })
    const repos = buildRepos({ conversation: withPlayer })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({ conversationId: "conv-1" })

    expect(result.playerCharacter).toEqual({
      name: "Alice",
      description: "A curious explorer.",
    })
  })

  it("stays pinned to the conversation's original character version (S129)", async () => {
    const oldVersion = CharacterVersion.create({
      id: "ver-old",
      characterId: "char-1",
      name: "Test Character",
      subtitle: null,
      profileImageAssetId: null,
      description: "Old description",
      instructions: null,
      greeting: "Hello!",
      versionNumber: 1,
      createdAt: now,
      cards: [],
    })
    const newVersion = CharacterVersion.create({
      id: "ver-new",
      characterId: "char-1",
      name: "Test Character",
      subtitle: null,
      profileImageAssetId: null,
      description: "New description",
      instructions: null,
      greeting: "Hello!",
      versionNumber: 2,
      createdAt: now,
      cards: [],
    })
    const pinnedConversation = Conversation.create({
      ...conversationProps(),
      versionId: "ver-old",
    })
    const repos = buildRepos({
      conversation: pinnedConversation,
      version: oldVersion,
      character: { character, currentVersion: newVersion },
    })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({ conversationId: "conv-1" })

    expect(result.characterVersion.id).toBe("ver-old")
    expect(result.characterVersion.description).toBe("Old description")
  })

  it("uses the linked lorebook version, not the live book (S133)", async () => {
    const pinnedVersion = CharacterVersion.create({
      id: "ver-linked",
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
    const messages = [
      buildMessage("msg-1", "user", "Tell me about the dragon", 1),
    ]
    const repos = buildRepos({
      messages,
      version: pinnedVersion,
      lorebookVersion: lorebookVersion(),
      liveLorebook: liveLorebookV2,
    })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({ conversationId: "conv-1" })

    expect(repos.lorebookRepository.findVersionById).toHaveBeenCalledWith(
      "lv-1",
    )
    expect(repos.lorebookRepository.findByCharacterId).not.toHaveBeenCalled()
    const contents = [
      ...(result.lorebook?.before ?? []),
      ...(result.lorebook?.after ?? []),
    ].map((entry) => entry.content)
    expect(contents).toContain("Lorebook v1 dragon lore.")
    expect(contents).not.toContain("Lorebook v2 dragon lore.")
  })

  it("keeps reading the pinned version when the live container is deleted", async () => {
    const pinnedVersion = CharacterVersion.create({
      id: "ver-deleted",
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
      lorebookVersionId: "lv-deleted",
    } as never)
    const messages = [
      buildMessage("msg-1", "user", "Tell me about the dragon", 1),
    ]
    const repos = buildRepos({
      messages,
      version: pinnedVersion,
      lorebookVersion: lorebookVersion({
        id: "lv-deleted",
        entriesJson: JSON.stringify([
          {
            id: "entry-deleted",
            keys: ["dragon"],
            content: "Deleted-book pinned lore.",
          },
        ]),
      }),
    })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({ conversationId: "conv-1" })

    const contents = [
      ...(result.lorebook?.before ?? []),
      ...(result.lorebook?.after ?? []),
    ].map((entry) => entry.content)
    expect(contents).toContain("Deleted-book pinned lore.")
    expect(repos.lorebookRepository.findVersionById).toHaveBeenCalledWith(
      "lv-deleted",
    )
    expect(repos.lorebookRepository.findByCharacterId).not.toHaveBeenCalled()
  })

  it("has no lorebook when the character version is not linked", async () => {
    const unlinkedVersion = CharacterVersion.create({
      id: "ver-unlinked",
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
      lorebookVersionId: null,
    } as never)
    const messages = [
      buildMessage("msg-1", "user", "Tell me about the dragon", 1),
    ]
    const repos = buildRepos({
      messages,
      version: unlinkedVersion,
      liveLorebook: liveLorebookV2,
    })
    const loader = new ConversationContextLoader(repos as never)

    const result = await loader.load({ conversationId: "conv-1" })

    expect(repos.lorebookRepository.findVersionById).not.toHaveBeenCalled()
    expect(repos.lorebookRepository.findByCharacterId).not.toHaveBeenCalled()
    expect(result.lorebook).toBeUndefined()
  })

  it("throws ConversationNotFoundError for a missing conversation", async () => {
    const loader = new ConversationContextLoader(
      buildRepos({ conversation: null }) as never
    )
    await expect(loader.load({ conversationId: "missing" })).rejects.toThrow(
      ConversationNotFoundError
    )
  })

  it("throws CharacterVersionNotFoundError for a missing version", async () => {
    const loader = new ConversationContextLoader(
      buildRepos({ version: null }) as never
    )
    await expect(loader.load({ conversationId: "conv-1" })).rejects.toThrow(
      CharacterVersionNotFoundError
    )
  })

  it("throws CharacterNotFoundError for a missing character", async () => {
    const loader = new ConversationContextLoader(
      buildRepos({ character: null }) as never
    )
    await expect(loader.load({ conversationId: "conv-1" })).rejects.toThrow(
      CharacterNotFoundError
    )
  })
})

describe("ConversationContextLoader message RAG integration", () => {
  const embeddingConfig = {
    provider: "ollama",
    providerInstanceId: null,
    model: DETERMINISTIC_EMBEDDING_MODEL,
    dimension: DETERMINISTIC_EMBEDDING_DIMENSION,
  }
  const excerpt = {
    messageId: "msg-old",
    position: 2,
    role: "assistant" as const,
    chunkIndex: 0,
    text: "El dragón escupe fuego en el bosque.",
    score: 0.91,
  }
  const selection = [
    {
      messageId: "msg-old",
      position: 2,
      chunkIndex: 0,
      included: true,
      score: 0.91,
      reason: "semantic" as const,
    },
  ]

  it("passes the shared inputs to the retrieval service and returns excerpts plus manifest data", async () => {
    const messages = [
      buildMessage("msg-old", "assistant", "before summary", 1),
      buildMessage("msg-4", "user", "after summary", 4),
    ]
    const pending = buildMessage("msg-5", "user", "Tell me about the dragon", 5)
    const repos = buildRepos({ messages, summary })
    const retrieve = vi.fn(async () => ({
      excerpts: [excerpt],
      selection,
      tokens: 12,
      budget: 800,
    }))
    const resolveEmbeddingConfig = vi.fn(async () => embeddingConfig)
    const loader = new ConversationContextLoader({
      ...repos,
      messageRagRetrieval: { retrieve } as never,
      resolveEmbeddingConfig,
    } as never)

    const result = await loader.load({
      conversationId: "conv-1",
      pendingMessages: [pending],
      excludeMessageId: "msg-4",
    })

    expect(resolveEmbeddingConfig).toHaveBeenCalledTimes(1)
    expect(retrieve).toHaveBeenCalledTimes(1)
    expect(retrieve).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: expect.objectContaining({ id: "conv-1" }),
        summary: expect.objectContaining({ id: "sum-1" }),
        pendingMessages: [pending],
        excludeMessageId: "msg-4",
        embedding: embeddingConfig,
      }),
    )
    expect(result.recalledExcerpts).toEqual([excerpt])
    expect(result.messageRag).toEqual({
      enabled: true,
      recalled: 1,
      tokens: 12,
      budget: 800,
      selection,
    })
  })

  it("omits messageRag and returns no excerpts when retrieval falls back", async () => {
    const repos = buildRepos({
      messages: [buildMessage("msg-4", "user", "after summary", 4)],
      summary,
    })
    const retrieve = vi.fn(async () => null)
    const loader = new ConversationContextLoader({
      ...repos,
      messageRagRetrieval: { retrieve } as never,
      resolveEmbeddingConfig: vi.fn(async () => embeddingConfig),
    } as never)

    const result = await loader.load({ conversationId: "conv-1" })

    expect(retrieve).toHaveBeenCalledTimes(1)
    expect(result.recalledExcerpts ?? []).toEqual([])
    expect(result.messageRag).toBeUndefined()
  })

  describe("RET2 query deadline", () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it("returns without a section after the hard deadline and ignores the late embedding result", async () => {
      vi.useFakeTimers()
      const pending = buildMessage(
        "msg-pending",
        "user",
        "Tell me about the dragon",
        5,
      )
      const archived = buildMessage(
        "msg-old",
        "assistant",
        "El dragón escupe fuego en el bosque con una promesa antigua.",
        1,
      )
      const messages = [
        archived,
        buildMessage("msg-3", "assistant", "last summarized", 3),
        buildMessage("msg-4", "user", "after summary", 4),
        pending,
      ]
      const repos = buildRepos({ messages, summary })
      const clean = parseOoc(archived.content).cleanedContent
      const chunk = chunkMessageText(archived.content)[0]!
      const expiredRow = {
        messageId: archived.id,
        chunkIndex: 0,
        conversationId: "conv-1",
        startOffset: chunk.start,
        endOffset: chunk.end,
        provider: embeddingConfig.provider,
        model: embeddingConfig.model,
        dimension: embeddingConfig.dimension,
        vector: Float32Array.from(new Array(8).fill(0.5)),
        textHash: createHash("sha256")
          .update(`${MESSAGE_RAG_VERSION}\n${clean.slice(chunk.start, chunk.end)}`)
          .digest("hex"),
        createdAt: now,
        updatedAt: now,
      }
      const deferredProvider = createDeferredEmbeddingProvider()
      const memoryRepository = {
        findById: vi.fn(async () => null),
        findByIds: vi.fn(async () => []),
        findByConversationId: vi.fn(async () => []),
        create: vi.fn(async (memory: unknown) => memory),
        update: vi.fn(async (memory: unknown) => memory),
        deleteById: vi.fn(async () => {}),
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
        registry: {
          listRegistered: () => ["ollama"],
          getAdapter: vi.fn(async () => deferredProvider),
          createAdapter: vi.fn(() => deferredProvider),
        },
        providerInstanceRepository: {
          list: vi.fn(async () => []),
          findById: vi.fn(async () => null),
          create: vi.fn(),
          update: vi.fn(),
          delete: vi.fn(async () => {}),
        } as never,
        memoryRepository: memoryRepository as never,
      })
      const retrieval = new MessageRagRetrievalService({
        messageEmbeddingRepository: {
          findChunksForConversation: vi.fn(async () => [expiredRow]),
          findByMessageIds: vi.fn(async () => [expiredRow]),
          replaceForMessage: vi.fn(async () => {}),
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
        } as never,
        messageRepository: repos.messageRepository,
        embeddingService: memoryEmbeddingService,
      } as never)
      const loader = new ConversationContextLoader({
        ...repos,
        messageRagRetrieval: retrieval,
        resolveEmbeddingConfig: vi.fn(async () => embeddingConfig),
      } as never)

      const promise = loader.load({
        conversationId: "conv-1",
        pendingMessages: [pending],
      })
      await vi.advanceTimersByTimeAsync(1_100)
      const result = await promise

      expect(result.recalledExcerpts ?? []).toEqual([])
      expect(result.messageRag).toBeUndefined()
      expect(deferredProvider.embedCalls).toBe(1)
      expect(deferredProvider.pendingCalls).toBe(1)

      deferredProvider.resolveAll()
      await Promise.resolve()
      await Promise.resolve()
      expect(result.recalledExcerpts ?? []).toEqual([])
      expect(result.messageRag).toBeUndefined()
    })
  })
})

function conversationProps(): ConversationProps {
  return {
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
  }
}
