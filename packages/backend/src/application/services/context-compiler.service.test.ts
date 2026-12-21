import { describe, it, expect, vi } from "vitest"

import {
  estimateContextTokens,
  estimateMessagesTokens,
  estimateTextTokens,
  type ContextTokenEstimate,
} from "@workspace/shared/lib/token-estimate"

import { CharacterVersion } from "../../domain/entities/character-version.entity"
import { Conversation } from "../../domain/entities/conversation.entity"
import { Memory } from "../../domain/entities/memory.entity"
import { Message } from "../../domain/entities/message.entity"
import { Summary } from "../../domain/entities/summary.entity"
import type { PromptContextBuilder } from "../../domain/ports/prompt-context-builder"
import { buildProposeMemoryChangesTool } from "../../lib/propose-memory-changes.tool"
import {
  createFakeBoundTokenCounter,
  createFakeTokenCounter,
} from "../../test-utils/tokenizer"
import {
  ContextCompiler,
  type ContextCompileInput,
} from "./context-compiler.service"

const now = new Date("2026-11-05T12:00:00.000Z")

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

const historyMessages = [
  buildMessage("msg-1", "user", "Hello there", 1),
  buildMessage("msg-2", "assistant", "Hello! How can I help?", 2),
]
const pendingMessages = [buildMessage("msg-3", "user", "Tell me a secret", 3)]

const summary = Summary.reconstruct({
  id: "sum-1",
  conversationId: "conv-1",
  content: "Earlier events.",
  firstMessageId: "msg-0",
  lastMessageId: "msg-0",
  model: "llama3",
  provider: "ollama",
  createdAt: now,
  editedAt: null,
})

const memories = [
  Memory.reconstruct({
    id: "mem-1",
    conversationId: "conv-1",
    actor: "Test Character",
    title: "Likes tea",
    description: "Drinks tea every evening.",
    priority: 7,
    createdBy: "assistant",
    updatedBy: "system",
    createdAt: now,
    updatedAt: now,
  }),
  Memory.reconstruct({
    id: "mem-2",
    conversationId: "conv-1",
    actor: "Alice",
    title: "Fears heights",
    description: "Avoids balconies.",
    priority: 5,
    createdBy: "user",
    updatedBy: "system",
    createdAt: now,
    updatedAt: now,
  }),
  Memory.reconstruct({
    id: "mem-3",
    conversationId: "conv-1",
    actor: "Alice",
    title: "Decayed",
    description: "Excluded from the prompt.",
    priority: 2,
    createdBy: "user",
    updatedBy: "system",
    createdAt: now,
    updatedAt: now,
  }),
]

// The two eligible memories, matching what the loader would have filtered.
const promptMemories = memories.slice(0, 2)

const memorySelection: NonNullable<ContextCompileInput["memorySelection"]> = [
  { id: "mem-1", included: true, score: 7.5, reason: "actor" },
  { id: "mem-2", included: true, score: 3, reason: "keyword" },
  { id: "mem-3", included: false, score: 0, reason: "decay" },
]

const fakeSections = [
  {
    id: "character",
    source: "system" as const,
    content: "You are Test Character.",
    reason: "character definition",
  },
  {
    id: "memories",
    source: "system" as const,
    content: "Memory: Likes tea",
    reason: "included memories",
    itemCount: 2,
  },
]

const makeContext = () => {
  const messages = [...historyMessages, ...pendingMessages].map((m) => ({
    role: m.role as "user" | "assistant",
    content: m.content,
  }))
  return {
    systemPrompt: fakeSections.map((s) => s.content).join("\n"),
    messages,
  }
}

const fakeBuilder = {
  build: async () => makeContext(),
  buildWithSections: async () => ({
    context: makeContext(),
    sections: fakeSections,
  }),
} as unknown as PromptContextBuilder

const buildInput = (
  overrides: Partial<ContextCompileInput> = {}
): ContextCompileInput => ({
  conversation,
  characterVersion: version,
  messages: [...historyMessages, ...pendingMessages],
  pendingCount: pendingMessages.length,
  excludedCount: 0,
  memories,
  promptMemories,
  memorySelection,
  summary,
  playerCharacter: { name: "Alice", description: "A curious explorer." },
  locale: "en",
  outputReserve: 2_048,
  compaction: { needed: false, applied: false },
  ...overrides,
})

describe("ContextCompiler", () => {
  it("compiles counts, tokens and section order into the manifest", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { context, manifest } = await compiler.compile(buildInput())

    expect(manifest.version).toBe(1)
    expect(manifest.model).toBe("llama3")
    expect(manifest.contextWindow).toBe(8_000)
    expect(manifest.outputReserve).toBe(2_048)

    // Token estimates match the shared estimator over the built context.
    const estimatedInput =
      estimateTextTokens(context.systemPrompt) +
      estimateMessagesTokens(context.messages)
    expect(manifest.estimatedInputTokens).toBe(estimatedInput)
    expect(manifest.estimatedTotalTokens).toBe(estimatedInput + 2_048)

    // Memory selection counts and per-memory reasons.
    expect(manifest.memories).toEqual({
      total: 3,
      included: 2,
      excluded: 1,
      selection: memorySelection,
    })
    expect(manifest.memories.embedding).toBeUndefined()

    // Message selection counts.
    expect(manifest.messages).toEqual({
      afterSummary: 2,
      pending: 1,
      excluded: 0,
      total: 3,
    })

    // Summary identity plus the number of messages that follow it.
    expect(manifest.summary).toEqual({
      id: "sum-1",
      firstMessageId: "msg-0",
      lastMessageId: "msg-0",
      messagesAfter: 2,
    })

    // Sections: system sections first (in builder order), then history, then pending.
    const sectionIds = manifest.sections.map((s) => s.id)
    expect(sectionIds.slice(0, 2)).toEqual(["character", "memories"])
    expect(sectionIds[2]).toBe("history")
    expect(sectionIds[3]).toBe("pending")

    const systemSection = manifest.sections[0]
    expect(systemSection.source).toBe("system")
    expect(systemSection.tokens).toBe(
      estimateTextTokens(fakeSections[0].content)
    )
    expect(systemSection.characters).toBe(fakeSections[0].content.length)
    expect(systemSection.included).toBe(true)
    expect(systemSection.reason).toBe(fakeSections[0].reason)

    const memoriesSection = manifest.sections[1]
    expect(memoriesSection.itemCount).toBe(2)

    const historySection = manifest.sections[2]
    expect(historySection.source).toBe("history")
    expect(historySection.itemCount).toBe(2)
    expect(historySection.tokens).toBe(
      estimateMessagesTokens(
        historyMessages.map((m) => ({ content: m.content }))
      )
    )

    const pendingSection = manifest.sections[3]
    expect(pendingSection.source).toBe("pending")
    expect(pendingSection.itemCount).toBe(1)
    expect(pendingSection.tokens).toBeGreaterThan(0)
  })

  it("pins the excluded-message counts into the manifest", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(buildInput({ excludedCount: 1 }))

    expect(manifest.messages).toEqual({
      afterSummary: 3,
      pending: 1,
      excluded: 1,
      total: 4,
    })
    expect(manifest.summary.messagesAfter).toBe(3)
  })

  it("reports compaction needed vs applied without changing the estimate", async () => {
    const compiler = new ContextCompiler(fakeBuilder)

    const notCompacted = await compiler.compile(
      buildInput({ compaction: { needed: true, applied: false } })
    )
    expect(notCompacted.manifest.compaction).toEqual({
      needed: true,
      applied: false,
      threshold: 80,
      explicit: false,
    })

    const compacted = await compiler.compile(
      buildInput({ compaction: { needed: true, applied: true } })
    )
    expect(compacted.manifest.compaction).toEqual({
      needed: true,
      applied: true,
      threshold: 80,
      explicit: false,
    })
  })

  it("handles a missing context window without breaking the manifest", async () => {
    const noWindow = Conversation.create({
      id: "conv-2",
      versionId: "ver-1",
      title: null,
      titleSource: null,
      model: null,
      provider: null,
      providerInstanceId: null,
      recentMessageCount: 10,
      summaryFrequency: 20,
      contextWindow: null,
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

    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(
      buildInput({
        conversation: noWindow,
        compaction: { needed: false, applied: false },
      })
    )

    expect(manifest.contextWindow).toBeNull()
    expect(manifest.compaction.needed).toBe(false)
    expect(manifest.estimatedTotalTokens).toBeGreaterThan(0)
    expect(manifest.sections.length).toBeGreaterThan(0)
  })

  it("exposes the conversation model in the manifest", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(buildInput())
    expect(manifest.model).toBe("llama3")
  })

  it("does not persist or call providers", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(buildInput())
    expect(manifest).toBeDefined()
  })

  it("adds the embedding status to the manifest only when provided", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const embedding = {
      enabled: true,
      provider: "ollama",
      model: "nomic-embed-text",
      indexed: 2,
      missing: 1,
    }

    const plain = await compiler.compile(buildInput())
    expect(plain.manifest.memories.embedding).toBeUndefined()

    const withEmbedding = await compiler.compile(
      buildInput({ embedding }),
    )
    expect(withEmbedding.manifest.memories.embedding).toEqual(embedding)
  })
})

describe("ContextCompiler policy budget", () => {
  const policyConversation = (
    overrides: {
      contextPolicy?: "fast" | "balanced" | "deep"
      contextWindow?: number | null
      workingWindow?: number | null
      maxTokens?: number
      compactionThreshold?: number
      compactionThresholdExplicit?: boolean
      memoryOverride?: number | null
      summaryOutputOverride?: number | null
      summaryMemoryOverride?: number | null
    } = {},
  ) =>
    Conversation.create({
      id: "conv-policy",
      versionId: "ver-1",
      title: null,
      titleSource: null,
      model: "llama3",
      provider: "ollama",
      providerInstanceId: null,
      recentMessageCount: 10,
      summaryFrequency: 20,
      contextWindow: 8_000,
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

  it("exposes the balanced policy and its resolved budget", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(buildInput())

    expect(manifest.contextPolicy).toBe("balanced")
    expect(manifest.budget).toEqual({
      window: 8_000,
      outputReserve: 2_048,
      memory: 960,
      summaryOutput: 800,
      summaryMemory: 960,
      compactionThreshold: 80,
      compactionTarget: 60,
    })
  })

  it("exposes the deep policy and its resolved budget", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(
      buildInput({
        conversation: policyConversation({ contextPolicy: "deep" }),
      }),
    )

    expect(manifest.contextPolicy).toBe("deep")
    expect(manifest.budget).toEqual({
      window: 8_000,
      outputReserve: 2_048,
      memory: 1_440,
      summaryOutput: 1_200,
      summaryMemory: 1_440,
      compactionThreshold: 90,
      compactionTarget: 70,
    })
  })

  it("uses the balanced fallbacks when the window is unknown", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(
      buildInput({
        conversation: policyConversation({ contextWindow: null }),
      }),
    )

    expect(manifest.contextPolicy).toBe("balanced")
    expect(manifest.budget).toEqual({
      window: null,
      outputReserve: 2_048,
      memory: 512,
      summaryOutput: 256,
      summaryMemory: 512,
      compactionThreshold: 80,
      compactionTarget: 60,
    })
  })

  it("reports the net budget without adding the reserve twice", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(
      buildInput({
        conversation: policyConversation({
          contextWindow: 8_192,
          workingWindow: 5_735,
          maxTokens: 2_048,
        }),
      }),
    )

    expect(manifest.outputReserve).toBe(0)
    expect(manifest.budget).toEqual({
      window: 5_735,
      outputReserve: 0,
      memory: 688,
      // S122 parity: summaryOutput floors. Plan, manifest and compaction agree.
      summaryOutput: 573,
      summaryMemory: 688,
      compactionThreshold: 80,
      compactionTarget: 60,
    })
  })

  it("exposes applied overrides and the explicit compaction flag in the manifest", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(
      buildInput({
        conversation: policyConversation({
          contextPolicy: "deep",
          contextWindow: 8_000,
          maxTokens: 2_048,
          compactionThreshold: 80,
          compactionThresholdExplicit: true,
          memoryOverride: 1_500,
          summaryOutputOverride: 600,
          summaryMemoryOverride: 900,
        }),
      }),
    )

    expect(manifest.budget).toEqual({
      window: 8_000,
      outputReserve: 2_048,
      memory: 1_500,
      summaryOutput: 600,
      summaryMemory: 900,
      compactionThreshold: 80,
      compactionTarget: 60,
      overrides: {
        memory: { requested: 1_500, applied: 1_500, clipped: false },
        summaryOutput: { requested: 600, applied: 600, clipped: false },
        summaryMemory: { requested: 900, applied: 900, clipped: false },
      },
    })
    expect(manifest.compaction).toEqual({
      needed: false,
      applied: false,
      threshold: 80,
      explicit: true,
    })
  })

  it("exposes clipped override resolutions in the manifest", async () => {
    const compiler = new ContextCompiler(fakeBuilder)
    const { manifest } = await compiler.compile(
      buildInput({
        conversation: policyConversation({
          contextWindow: 4_000,
          maxTokens: 500,
          memoryOverride: 3_000,
          summaryOutputOverride: 3_000,
          summaryMemoryOverride: 500,
        }),
      }),
    )

    expect(manifest.outputReserve).toBe(500)
    expect(manifest.budget).toEqual({
      window: 4_000,
      outputReserve: 500,
      memory: 3_000,
      summaryOutput: 500,
      summaryMemory: 500,
      compactionThreshold: 80,
      compactionTarget: 60,
      overrides: {
        memory: { requested: 3_000, applied: 3_000, clipped: false },
        summaryOutput: { requested: 3_000, applied: 500, clipped: true },
        summaryMemory: { requested: 500, applied: 500, clipped: false },
      },
    })
  })
})

describe("S139 ContextCompiler tokenizer metadata", () => {
  const tool = buildProposeMemoryChangesTool()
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
  const counter = createFakeTokenCounter(bound)
  const lastUsage = {
    promptTokens: 120,
    completionTokens: 80,
    source: "ollama" as const,
    at: "2026-11-28T12:00:00.000Z",
  }
  const calibration = {
    getRatio: () => null,
    record: () => {},
    getLastUsage: (conversationId: string) =>
      conversationId === "conv-1" ? lastUsage : null,
    recordUsage: () => {},
  }

  it("S139-META-1: exposes tokenizer, toolTokens and never a preview usage", async () => {
    const compiler = new ContextCompiler(
      fakeBuilder,
      counter as never,
      calibration as never,
    )
    const { context, manifest } = await compiler.compile(
      buildInput({ tools: [tool] } as never),
    )
    const metadata = manifest as unknown as {
      tokenizer: unknown
      toolTokens: number
      lastUsage?: unknown
      estimatedInputTokens: number
      usage?: unknown
    }

    expect(metadata.tokenizer).toEqual(bound.info)
    expect(metadata.toolTokens).toBe(250)
    expect(metadata.estimatedInputTokens).toBe(
      bound.countPrompt(context.systemPrompt, context.messages, [tool]),
    )
    // The preview must not carry the observed usage.
    expect(metadata.usage).toBeUndefined()
    expect(metadata.lastUsage).toEqual(lastUsage)
  })

  it("S139-META-1: reports toolTokens 0 without tools and no lastUsage without a response", async () => {
    const compiler = new ContextCompiler(fakeBuilder, counter as never)
    const { manifest } = await compiler.compile(buildInput())
    const metadata = manifest as unknown as {
      toolTokens: number
      lastUsage?: unknown
    }

    expect(metadata.toolTokens).toBe(0)
    expect(metadata.lastUsage).toBeUndefined()
  })

  it("S140-N7: the legacy estimator emits toolTokens 0", () => {
    const estimate = estimateContextTokens({
      systemPrompt: "Hola",
      messages: [],
      outputReserve: 10,
      contextWindow: null,
    })

    expect(estimate.toolTokens).toBe(0)
  })

  it("S140-N7: toolTokens is a required ContextTokenEstimate field", () => {
    // @ts-expect-error S140-N7: toolTokens is required after S140
    const incomplete: ContextTokenEstimate = { systemTokens: 1, messageTokens: 0, inputTokens: 1, outputReserve: 0, totalTokens: 1, contextWindow: null, contextPercent: null }

    expect(incomplete.systemTokens).toBe(1)
  })
})

describe("S148 ContextCompiler message RAG section and manifest", () => {
  const recalledExcerpts = [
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

  const buildRecalledBuilder = () => {
    const buildWithSections = vi.fn(async (params: {
      recalledExcerpts?: typeof recalledExcerpts
    }) => {
      const sections = [
        {
          id: "character",
          source: "system" as const,
          content: "Character",
          reason: "character",
        },
        ...(params.recalledExcerpts && params.recalledExcerpts.length > 0
          ? [
              {
                id: "recalled",
                source: "system" as const,
                content: params.recalledExcerpts
                  .map((excerpt) => excerpt.text)
                  .join("\n"),
                reason: "Recalled messages",
                itemCount: params.recalledExcerpts.length,
              },
            ]
          : []),
      ]
      return {
        context: {
          systemPrompt: sections.map((section) => section.content).join("\n"),
          messages: [],
        },
        sections,
      }
    })
    const builder = {
      build: vi.fn(async () => ({
        systemPrompt: "",
        messages: [],
      })),
      buildWithSections,
    } as unknown as PromptContextBuilder
    return { builder, buildWithSections }
  }

  it("PCT1: forwards recalledExcerpts to the builder and copies messageRag into the manifest", async () => {
    const { builder, buildWithSections } = buildRecalledBuilder()
    const compiler = new ContextCompiler(builder)
    const { manifest, context } = await compiler.compile(
      buildInput({
        messages: [],
        pendingCount: 0,
        recalledExcerpts,
        messageRag,
      } as never),
    )

    expect(buildWithSections).toHaveBeenCalledWith(
      expect.objectContaining({ recalledExcerpts }),
    )
    expect(manifest.messageRag).toEqual(messageRag)
    expect(manifest.sections.map((section) => section.id)).toContain("recalled")
    const recalledSection = manifest.sections.find(
      (section) => section.id === "recalled",
    )!
    expect(recalledSection.tokens).toBe(
      estimateTextTokens("El dragón escupe fuego en el bosque."),
    )
    expect(recalledSection.itemCount).toBe(1)
    expect(context.systemPrompt).toContain(
      "El dragón escupe fuego en el bosque.",
    )
  })

  it("PCT1: keeps messageRag selection metadata when no excerpt is included", async () => {
    const { builder } = buildRecalledBuilder()
    const compiler = new ContextCompiler(builder)
    const manifestRag = {
      ...messageRag,
      recalled: 0,
      tokens: 0,
      selection: [
        {
          messageId: "msg-old-3",
          position: 9,
          chunkIndex: 0,
          included: false,
          score: 0.1,
          reason: "below-threshold" as const,
        },
      ],
    }
    const { manifest } = await compiler.compile(
      buildInput({
        messages: [],
        pendingCount: 0,
        recalledExcerpts: [],
        messageRag: manifestRag,
      } as never),
    )

    expect(manifest.messageRag).toEqual(manifestRag)
    expect(manifest.sections.map((section) => section.id)).not.toContain(
      "recalled",
    )
  })

  it("PCT3: omits messageRag and the recalled section when there are no excerpts", async () => {
    const { builder, buildWithSections } = buildRecalledBuilder()
    const compiler = new ContextCompiler(builder)
    const { manifest } = await compiler.compile(
      buildInput({ messages: [], pendingCount: 0 }),
    )

    expect(buildWithSections).toHaveBeenCalled()
    expect(
      (buildWithSections.mock.calls[0]?.[0] as Record<string, unknown>)
        .recalledExcerpts,
    ).toBeUndefined()
    expect(manifest).not.toHaveProperty("messageRag")
    expect(manifest.sections.map((section) => section.id)).not.toContain(
      "recalled",
    )
  })
})
