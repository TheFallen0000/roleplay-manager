import { describe, expect, it, vi } from "vitest"

import type { SummaryDTO } from "@workspace/shared/types/summary"

import { ContextCompactionService } from "./context-compaction.service"
import type { GenerateSummaryUseCase } from "../use-cases/summary/generate-summary.use-case"
import { Conversation } from "../../domain/entities/conversation.entity"
import { CharacterVersion } from "../../domain/entities/character-version.entity"
import { Message } from "../../domain/entities/message.entity"
import { Summary } from "../../domain/entities/summary.entity"
import type { PromptContextBuilder } from "../../domain/ports/prompt-context-builder"
import type { Logger } from "../../domain/ports/logger.port"
import {
  createFakeBoundTokenCounter,
  createFakeTokenCounter,
  createLegacyBoundTokenCounter,
} from "../../test-utils/tokenizer"

const now = new Date("2026-10-28T12:00:00.000Z")

const version = CharacterVersion.create({
  id: "ver-1",
  characterId: "char-1",
  name: "TestChar",
  subtitle: null,
  profileImageAssetId: null,
  description: "A test character",
  instructions: null,
  greeting: "Hello!",
  versionNumber: 1,
  createdAt: now,
  cards: [],
})

const conversation = (overrides: {
  contextWindow?: number | null
  workingWindow?: number | null
  maxTokens?: number
  compactionThreshold?: number
  compactionThresholdExplicit?: boolean
  memoryOverride?: number | null
  summaryOutputOverride?: number | null
  summaryMemoryOverride?: number | null
} = {}) =>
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
    contextWindow: 1_000,
    maxTokens: 100,
    compactionThreshold: 80,
    temperature: 0.7,
    topP: 0.9,
    frequencyPenalty: 0,
    presencePenalty: 0,
    stopSequences: [],
    memoryProposalMode: "auto",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })

const messages = (count: number, length = 300): Message[] =>
  Array.from({ length: count }, (_, index) =>
    Message.create({
      id: `msg-${index}`,
      conversationId: "conv-1",
      role: index % 2 === 0 ? "user" : "assistant",
      content: `${index}:` + "x".repeat(length),
      position: index,
      alternatives: [],
      alternativesCursor: 0,
      createdAt: now,
      editedAt: null,
    }),
  )

// Exact 300-char messages so the fixture matrix's token arithmetic holds:
// 110 system tokens + 114 tokens per message.
const uniformMessages = (count: number): Message[] =>
  Array.from({ length: count }, (_, index) =>
    Message.create({
      id: `msg-${index}`,
      conversationId: "conv-1",
      role: index % 2 === 0 ? "user" : "assistant",
      content: "x".repeat(300),
      position: index,
      alternatives: [],
      alternativesCursor: 0,
      createdAt: now,
      editedAt: null,
    }),
  )

const builder = (systemLength = 300): PromptContextBuilder => ({
  build: async (params) => ({
    systemPrompt: "s".repeat(systemLength) + (params.summary?.content ?? ""),
    messages: params.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
  }),
  buildWithSections: async (params) => ({
    context: {
      systemPrompt: "s".repeat(systemLength) + (params.summary?.content ?? ""),
      messages: params.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    },
    sections: [],
  }),
})

const logger: Logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(),
}

const summaryDTO: SummaryDTO = {
  id: "sum-1",
  conversationId: "conv-1",
  content: "A compact summary.",
  firstMessageId: "msg-0",
  lastMessageId: "msg-8",
  model: "llama3",
  provider: "ollama",
  createdAt: now.toISOString(),
  editedAt: null,
}

const buildSummaryUseCase = (result: unknown) =>
  ({ execute: vi.fn(async () => result) }) as unknown as GenerateSummaryUseCase

const buildService = (
  promptBuilder = builder(),
  summaryUseCase = buildSummaryUseCase({ summary: summaryDTO }),
) =>
  new ContextCompactionService(promptBuilder, summaryUseCase, logger)

describe("ContextCompactionService", () => {
  it("does not compact without a context window", async () => {
    const service = buildService()
    const input = {
      conversation: conversation({ contextWindow: null }),
      characterVersion: version,
      messages: messages(10),
      memories: [],
      latestSummary: null,
    }

    expect(await service.needsCompaction(input)).toBe(false)
    const result = await service.compact(input)
    expect(result.ok && result.compacted).toBe(false)
  })

  it("does not compact when the context is below the threshold", async () => {
    const service = buildService()
    const input = {
      conversation: conversation(),
      characterVersion: version,
      messages: messages(2, 20),
      memories: [],
      latestSummary: null,
    }

    expect(await service.needsCompaction(input)).toBe(false)
  })

  it("summarizes the oldest messages and keeps the newest that fit", async () => {
    const summaryUseCase = buildSummaryUseCase({ summary: summaryDTO })
    const service = buildService(builder(), summaryUseCase)
    const input = {
      conversation: conversation(),
      characterVersion: version,
      messages: messages(10),
      memories: [],
      latestSummary: null,
      locale: "en" as const,
    }

    expect(await service.needsCompaction(input)).toBe(true)
    const result = await service.compact(input)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.compacted).toBe(true)
    expect(result.messages.map((message) => message.id)).toEqual([
      "msg-8",
      "msg-9",
    ])
    expect(result.summaryGenerated).toEqual(summaryDTO)
    expect(result.warning).toBeNull()
    expect(summaryUseCase.execute).toHaveBeenCalledWith("conv-1", {
      locale: "en",
      upToMessageId: "msg-7",
      maxTokens: 256,
    })
  })

  it("shrinks the summary and the output reserve instead of failing", async () => {
    const execute = vi.fn(async () => ({
      summary: { ...summaryDTO, content: "short" },
    }))
    const summaryUseCase = { execute } as unknown as GenerateSummaryUseCase
    const service = new ContextCompactionService(
      builder(500),
      summaryUseCase,
      logger,
    )

    const result = await service.compact({
      conversation: conversation({ contextWindow: 2_000, maxTokens: 1_200 }),
      characterVersion: version,
      messages: messages(3),
      memories: [],
      latestSummary: null,
      locale: "en",
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.outputTokens).toBe(1_173)
    expect(result.warning?.code).toBe("OUTPUT_REDUCED")
    expect(execute).toHaveBeenCalledWith("conv-1", {
      locale: "en",
      upToMessageId: "msg-1",
      maxTokens: 128,
    })
  })

  it("reduces the output reserve instead of failing when there is no prefix", async () => {
    const latestSummary = Summary.reconstruct({
      ...summaryDTO,
      content: "previous",
      lastMessageId: "msg-0",
      createdAt: now,
      editedAt: null,
    })
    const service = buildService()

    const result = await service.compact({
      conversation: conversation({ maxTokens: 900 }),
      characterVersion: version,
      messages: messages(2),
      memories: [],
      latestSummary,
      locale: "en",
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summaryGenerated).toBeNull()
    expect(result.outputTokens).toBe(332)
    expect(result.warning?.code).toBe("OUTPUT_REDUCED")
    expect(result.messages).toHaveLength(2)
  })

  it("forces a manual compaction and keeps only the newest messages", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const summaryUseCase = { execute } as unknown as GenerateSummaryUseCase
    const service = new ContextCompactionService(
      builder(),
      summaryUseCase,
      logger,
    )

    const result = await service.compact(
      {
        conversation: conversation(),
        characterVersion: version,
        messages: messages(10),
        memories: [],
        latestSummary: null,
        locale: "en",
      },
      { force: true, keepRecentMessages: 2 },
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.messages.map((message) => message.id)).toEqual([
      "msg-8",
      "msg-9",
    ])
    expect(execute).toHaveBeenCalledWith("conv-1", {
      locale: "en",
      upToMessageId: "msg-7",
      maxTokens: 256,
    })
  })

  it("drops a summary that does not fit instead of failing", async () => {
    const longSummary = {
      ...summaryDTO,
      content: "s".repeat(5_000),
    }
    const summaryUseCase = buildSummaryUseCase({ summary: longSummary })
    const service = buildService(builder(), summaryUseCase)

    const result = await service.compact({
      conversation: conversation(),
      characterVersion: version,
      messages: messages(10),
      memories: [],
      latestSummary: null,
      locale: "en",
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summary).toBeNull()
    expect(result.summaryGenerated).toEqual(longSummary)
    expect(result.warning?.code).toBe("SUMMARY_DROPPED")
  })

  it("trims and warns when the summary fails", async () => {
    const summaryUseCase = buildSummaryUseCase({
      error: { code: "STREAMING_FAILED", message: "provider down" },
    })
    const service = buildService(builder(), summaryUseCase)
    const result = await service.compact({
      conversation: conversation(),
      characterVersion: version,
      messages: messages(10),
      memories: [],
      latestSummary: null,
      locale: "en",
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summaryGenerated).toBeNull()
    expect(result.warning?.code).toBe("SUMMARY_FAILED_TRIMMED")
    expect(result.summary).toBeNull()
    expect(result.messages.length).toBeLessThan(10)
  })

  it("fails when the system prompt alone does not fit", async () => {
    const service = buildService(builder(4_000))
    const result = await service.compact({
      conversation: conversation(),
      characterVersion: version,
      messages: messages(10),
      memories: [],
      latestSummary: null,
      locale: "en",
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe("CONTEXT_TOO_LARGE")
  })
})

describe("ContextCompactionService effective window", () => {
  const netInput = (count: number) => ({
    conversation: conversation({
      contextWindow: 8_192,
      workingWindow: 5_735,
      maxTokens: 2_048,
    }),
    characterVersion: version,
    messages: uniformMessages(count),
    memories: [],
    latestSummary: null,
    locale: "en" as const,
  })

  it("does not apply the output reserve twice in net mode", async () => {
    const service = buildService()

    // input at 39 messages = 110 + 39 * 114 = 4556, below 4588.
    expect(await service.needsCompaction(netInput(39))).toBe(false)
    // input at 40 messages = 110 + 40 * 114 = 4670, above 4588.
    expect(await service.needsCompaction(netInput(40))).toBe(true)
  })

  it("keeps the output reserve for a legacy raw row", async () => {
    const service = buildService()
    const input = {
      ...netInput(39),
      conversation: conversation({
        contextWindow: 8_192,
        workingWindow: null,
        maxTokens: 2_048,
      }),
    }

    // 4556 input + 2048 reserve = 6604, above 6553.6 (8192 * 80%).
    expect(await service.needsCompaction(input)).toBe(true)
  })

  it("compacts a net conversation without subtracting the output twice", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )

    const result = await service.compact(netInput(40))

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.compacted).toBe(true)
    expect(result.outputTokens).toBe(2_048)
    // 5735 * 0.1 = 573.5 -> floor 573, matching the plan and manifest.
    expect(execute).toHaveBeenCalledWith("conv-1", {
      locale: "en",
      upToMessageId: "msg-15",
      maxTokens: 573,
    })
  })

  it("keeps the legacy raw budget identical", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )
    const input = {
      ...netInput(40),
      conversation: conversation({
        contextWindow: 8_192,
        workingWindow: null,
        maxTokens: 2_048,
      }),
    }

    const result = await service.compact(input)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.outputTokens).toBe(2_048)
    expect(execute).toHaveBeenCalledWith("conv-1", {
      locale: "en",
      upToMessageId: "msg-23",
      maxTokens: 819,
    })
  })

  it("does not shrink the summary budget in net mode", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )
    const input = {
      ...netInput(40),
      conversation: conversation({
        contextWindow: 2_048,
        workingWindow: 768,
        maxTokens: 1_280,
      }),
    }

    const result = await service.compact(input)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.outputTokens).toBe(1_280)
    expect(execute).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ maxTokens: 256 }),
    )
  })

  it("stays robust with a tiny positive working window", async () => {
    const service = buildService()
    const input = {
      ...netInput(40),
      conversation: conversation({
        contextWindow: 8_192,
        workingWindow: 128,
        maxTokens: 2_048,
      }),
    }

    const result = await service.compact(input)

    expect(result).toHaveProperty("ok")
    if (result.ok) {
      expect(result.outputTokens).toBeGreaterThanOrEqual(0)
    } else {
      expect(result.error.code).toBe("CONTEXT_TOO_LARGE")
    }
  })
})

describe("ContextCompactionService context policy", () => {
  type Policy = "fast" | "balanced" | "deep"

  const policyConversation = (
    policy: Policy,
    overrides: {
      compactionThreshold?: number
      compactionThresholdExplicit?: boolean
      summaryOutputOverride?: number | null
      memoryOverride?: number | null
      summaryMemoryOverride?: number | null
      recentMessageCount?: number
      summaryFrequency?: number
    } = {},
  ) =>
    Conversation.create({
      id: "conv-1",
      versionId: "ver-1",
      title: null,
      titleSource: null,
      model: "llama3",
      provider: "ollama",
      providerInstanceId: null,
      recentMessageCount: overrides.recentMessageCount ?? 10,
      summaryFrequency: overrides.summaryFrequency ?? 20,
      // Net window: 3500 input tokens with no reply reserve to subtract.
      contextWindow: 4_000,
      workingWindow: 3_500,
      maxTokens: 500,
      contextPolicy: policy,
      temperature: 0.7,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      stopSequences: [],
      memoryProposalMode: "auto",
      createdAt: now,
      updatedAt: now,
      ...(overrides.compactionThreshold !== undefined
        ? { compactionThreshold: overrides.compactionThreshold }
        : {}),
      ...(overrides.compactionThresholdExplicit !== undefined
        ? { compactionThresholdExplicit: overrides.compactionThresholdExplicit }
        : {}),
      ...(overrides.summaryOutputOverride !== undefined
        ? { summaryOutputOverride: overrides.summaryOutputOverride }
        : {}),
      ...(overrides.memoryOverride !== undefined
        ? { memoryOverride: overrides.memoryOverride }
        : {}),
      ...(overrides.summaryMemoryOverride !== undefined
        ? { summaryMemoryOverride: overrides.summaryMemoryOverride }
        : {}),
    })

  const policyInput = (
    policy: Policy,
    count: number,
    overrides: {
      compactionThreshold?: number
      compactionThresholdExplicit?: boolean
      summaryOutputOverride?: number | null
      memoryOverride?: number | null
      summaryMemoryOverride?: number | null
      recentMessageCount?: number
      summaryFrequency?: number
    } = {},
  ) => ({
    conversation: policyConversation(policy, overrides),
    characterVersion: version,
    messages: uniformMessages(count),
    memories: [],
    latestSummary: null,
    locale: "en" as const,
  })

  it.each([
    // threshold: 70% of 3500 = 2450 tokens; 110 + 21 * 114 = 2504.
    ["fast", 20, false, 21, true],
    // threshold: 80% of 3500 = 2800 tokens; 110 + 23 * 114 = 2732 / 2846.
    ["balanced", 23, false, 24, true],
    // threshold: 90% of 3500 = 3150 tokens; 110 + 26 * 114 = 3074 / 3188.
    ["deep", 26, false, 27, true],
  ] as const)(
    "uses the %s policy threshold for a new conversation",
    async (policy, belowCount, belowExpected, aboveCount, aboveExpected) => {
      const service = buildService()

      expect(
        await service.needsCompaction(policyInput(policy, belowCount)),
      ).toBe(belowExpected)
      expect(
        await service.needsCompaction(policyInput(policy, aboveCount)),
      ).toBe(aboveExpected)
    },
  )

  it.each([
    ["fast", 20, false, 21, true],
    ["deep", 26, false, 27, true],
  ] as const)(
    "treats compactionThreshold 80 as the legacy default for %s (an explicit 80 cannot be distinguished)",
    async (policy, belowCount, belowExpected, aboveCount, aboveExpected) => {
      const service = buildService()

      // 80 is the pre-S138 default: it is not a user override, so fast/deep
      // must keep their own 70/90 threshold. Only a value != 80 (e.g. 85) is
      // treated as explicit and wins.
      expect(
        await service.needsCompaction(
          policyInput(policy, belowCount, { compactionThreshold: 80 }),
        ),
      ).toBe(belowExpected)
      expect(
        await service.needsCompaction(
          policyInput(policy, aboveCount, { compactionThreshold: 80 }),
        ),
      ).toBe(aboveExpected)
    },
  )

  it.each(["fast", "deep"] as const)(
    "lets an explicit 80 threshold win over the %s policy threshold",
    async (policy) => {
      const service = buildService()

      // Explicit 80% of 3500 = 2800 tokens; 110 + 23 * 114 = 2732 / 2846.
      expect(
        await service.needsCompaction(
          policyInput(policy, 23, {
            compactionThreshold: 80,
            compactionThresholdExplicit: true,
          }),
        ),
      ).toBe(false)
      expect(
        await service.needsCompaction(
          policyInput(policy, 24, {
            compactionThreshold: 80,
            compactionThresholdExplicit: true,
          }),
        ),
      ).toBe(true)
    },
  )

  it("uses summaryOutputOverride as the summary budget", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )

    const result = await service.compact(
      policyInput("balanced", 31, { summaryOutputOverride: 777 }),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(execute).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ maxTokens: 777 }),
    )
  })

  it.each(["fast", "balanced", "deep"] as const)(
    "lets a saved threshold win over the %s policy threshold",
    async (policy) => {
      const service = buildService()

      // Explicit 85% -> 2975 tokens; 110 + 25 * 114 = 2960 / 3074.
      expect(
        await service.needsCompaction(
          policyInput(policy, 25, {
            compactionThreshold: 85,
            compactionThresholdExplicit: true,
          }),
        ),
      ).toBe(false)
      expect(
        await service.needsCompaction(
          policyInput(policy, 26, {
            compactionThreshold: 85,
            compactionThresholdExplicit: true,
          }),
        ),
      ).toBe(true)
    },
  )

  it.each([
    // target 50%, summary 175: keep 1465 -> 12 raw, leading assistant trimmed -> 11
    ["fast", 11, 175],
    // target 60%, summary 350: keep 1640 -> 14 raw, leading assistant trimmed -> 13
    ["balanced", 13, 350],
    // target 70%, summary 525: keep 1815 -> 15 raw, starts on a user turn -> 15
    ["deep", 15, 525],
  ] as const)(
    "uses the %s policy threshold/target and summary budget without a second margin",
    async (policy, keptCount, summaryMaxTokens) => {
      const execute = vi.fn(async () => ({ summary: summaryDTO }))
      const service = new ContextCompactionService(
        builder(),
        { execute } as unknown as GenerateSummaryUseCase,
        logger,
      )

      const result = await service.compact(policyInput(policy, 31))

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.messages).toHaveLength(keptCount)
      expect(execute).toHaveBeenCalledWith(
        "conv-1",
        expect.objectContaining({ maxTokens: summaryMaxTokens }),
      )
    },
  )

  it("derives the target with resolveCompactionTarget for an explicit 85 (80 is not explicit)", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )

    // Balanced summary 350, target 65% = 2275 -> keep 1815 -> 15 raw.
    const result = await service.compact(
      policyInput("balanced", 31, {
        compactionThreshold: 85,
        compactionThresholdExplicit: true,
      }),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.messages).toHaveLength(15)
  })

  it.each([
    ["fast", 11, 175],
    ["deep", 15, 525],
  ] as const)(
    "keeps the %s policy target when compactionThreshold is 80",
    async (policy, keptCount, summaryMaxTokens) => {
      const execute = vi.fn(async () => ({ summary: summaryDTO }))
      const service = new ContextCompactionService(
        builder(),
        { execute } as unknown as GenerateSummaryUseCase,
        logger,
      )

      const result = await service.compact(
        policyInput(policy, 31, { compactionThreshold: 80 }),
      )

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.messages).toHaveLength(keptCount)
      expect(execute).toHaveBeenCalledWith(
        "conv-1",
        expect.objectContaining({ maxTokens: summaryMaxTokens }),
      )
    },
  )

  it("does not reset a saved threshold when the policy changes to deep", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )

    // Saved 85%: target 65% = 2275, deep summary 525 -> keep 1640 -> 14 raw,
    // leading assistant trimmed -> 13. Resetting to the deep default (90/70)
    // would keep 15 instead.
    const result = await service.compact(
      policyInput("deep", 31, {
        compactionThreshold: 85,
        compactionThresholdExplicit: true,
      }),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.messages).toHaveLength(13)
    expect(execute).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ maxTokens: 525 }),
    )
  })

  it("does not read recentMessageCount or summaryFrequency", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )

    const low = await service.compact(
      policyInput("balanced", 30, {
        recentMessageCount: 3,
        summaryFrequency: 5,
      }),
    )
    const high = await service.compact(
      policyInput("balanced", 30, {
        recentMessageCount: 50,
        summaryFrequency: 60,
      }),
    )

    expect(low.ok && high.ok).toBe(true)
    if (!low.ok || !high.ok) return
    expect(high.messages.map((message) => message.id)).toEqual(
      low.messages.map((message) => message.id),
    )
    expect(execute).toHaveBeenCalledTimes(2)
  })
})

describe("S139 ContextCompactionService counter injection", () => {
  const counterMessages = (count: number): Message[] =>
    Array.from({ length: count }, (_, index) =>
      Message.create({
        id: `msg-${index}`,
        conversationId: "conv-1",
        role: index % 2 === 0 ? "user" : "assistant",
        content: `${index}:` + "x".repeat(88),
        position: index,
        alternatives: [],
        alternativesCursor: 0,
        createdAt: now,
        editedAt: null,
      }),
    )

  const counter = () =>
    createFakeTokenCounter(
      createFakeBoundTokenCounter({
        countText: (text) => text.length,
        messageOverhead: 4,
        toolOverhead: 0,
      }),
    )

  it("S139-COMP-1: compacts where the exact counter crosses the threshold and the heuristic does not", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const input = {
      conversation: conversation(),
      characterVersion: version,
      messages: counterMessages(6),
      memories: [],
      latestSummary: null,
      locale: "en" as const,
    }

    const legacy = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )
    // Heuristic: 110 system + 6 * 37 = 332 < 800.
    expect(await legacy.needsCompaction(input)).toBe(false)

    const exact = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
      counter() as never,
    )
    // Exact: 300 system + 6 * (90 + 4) = 864 >= 800.
    expect(await exact.needsCompaction(input)).toBe(true)

    const result = await exact.compact(input)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.messages.length).toBeLessThan(input.messages.length)
    // system (300) + summary (18) + kept messages + output reserve <= window.
    const keptCharacters = result.messages.reduce(
      (total, message) => total + message.content.length + 4,
      0,
    )
    expect(300 + 18 + keptCharacters + result.outputTokens).toBeLessThanOrEqual(
      1_000,
    )
  })

  it("S139-COMP-2: a legacy counter reproduces today's compaction boundary", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      builder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
      createFakeTokenCounter(createLegacyBoundTokenCounter()) as never,
    )

    const result = await service.compact({
      conversation: conversation({
        contextWindow: 8_192,
        workingWindow: 5_735,
        maxTokens: 2_048,
      }),
      characterVersion: version,
      messages: uniformMessages(40),
      memories: [],
      latestSummary: null,
      locale: "en",
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.outputTokens).toBe(2_048)
    expect(execute).toHaveBeenCalledWith("conv-1", {
      locale: "en",
      upToMessageId: "msg-15",
      maxTokens: 573,
    })
  })
})

describe("S148 ContextCompactionService recalled excerpts", () => {
  const excerpt = (id: string, score: number, chars: number) => ({
    messageId: id,
    position: 1,
    role: "assistant" as const,
    chunkIndex: 0,
    text: `${id}:` + "x".repeat(chars),
    score,
  })

  const ragBuilder = (baseLength = 300): PromptContextBuilder => {
    const systemPromptFor = (params: {
      recalledExcerpts?: { text: string }[]
    }) => {
      const excerpts = params.recalledExcerpts ?? []
      return [
        "s".repeat(baseLength),
        ...excerpts.map((item) => item.text),
      ].join("\n")
    }
    return {
      build: async (params) => ({
        systemPrompt: systemPromptFor(params as never),
        messages: params.messages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
      }),
      buildWithSections: async (params) => ({
        context: {
          systemPrompt: systemPromptFor(params as never),
          messages: params.messages.map((message) => ({
            role: message.role,
            content: message.content,
          })),
        },
        sections: [],
      }),
    }
  }

  const baseInput = (recalledExcerpts: ReturnType<typeof excerpt>[]) => ({
    conversation: conversation({
      contextWindow: 2_000,
      maxTokens: 200,
    }),
    characterVersion: version,
    messages: messages(10),
    memories: [],
    latestSummary: null,
    locale: "en" as const,
    recalledExcerpts,
  })

  it("PCT1: includes recalled excerpts in selection and compaction estimates", async () => {
    const service = buildService(ragBuilder())
    const without = baseInput([])
    const withExcerpts = baseInput([excerpt("high", 0.9, 600)])

    expect(await service.needsCompaction(without)).toBe(false)
    expect(await service.needsCompaction(withExcerpts as never)).toBe(true)
  })

  it("PCT2: drops the lowest-score excerpt first and returns the effective fragments", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const service = new ContextCompactionService(
      ragBuilder(),
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )
    const high = excerpt("high", 0.9, 1_600)
    const low = excerpt("low", 0.6, 1_600)

    const result = await service.compact(baseInput([low, high]) as never)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const effective = (
      result as unknown as { recalledExcerpts?: { messageId: string }[] }
    ).recalledExcerpts
    expect(effective?.map((item) => item.messageId)).toEqual(["high"])
    expect(result.messages.length).toBeGreaterThan(0)
    expect(execute).toHaveBeenCalled()
  })

  it("PCT2: re-runs compaction without fragments before returning CONTEXT_TOO_LARGE", async () => {
    const execute = vi.fn(async () => ({ summary: summaryDTO }))
    const base = ragBuilder()
    const seenExcerptIds: string[][] = []
    const recordingBuilder: PromptContextBuilder = {
      build: async (params) => {
        seenExcerptIds.push(
          ((params as { recalledExcerpts?: { messageId: string }[] })
            .recalledExcerpts ?? []).map((item) => item.messageId),
        )
        return base.build(params)
      },
      buildWithSections: async (params) => {
        seenExcerptIds.push(
          ((params as { recalledExcerpts?: { messageId: string }[] })
            .recalledExcerpts ?? []).map((item) => item.messageId),
        )
        return base.buildWithSections(params)
      },
    }
    const service = new ContextCompactionService(
      recordingBuilder,
      { execute } as unknown as GenerateSummaryUseCase,
      logger,
    )
    const huge = excerpt("huge", 0.95, 3_200)

    const withoutFragments = await service.compact(baseInput([]))
    seenExcerptIds.length = 0
    const result = await service.compact(baseInput([huge]) as never)

    expect(withoutFragments.ok).toBe(true)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const effective = (
      result as unknown as { recalledExcerpts?: { messageId: string }[] }
    ).recalledExcerpts
    expect(effective ?? []).toEqual([])
    expect(result.messages.length).toBeGreaterThan(0)
    expect(seenExcerptIds.some((ids) => ids.includes("huge"))).toBe(true)
    expect(seenExcerptIds[seenExcerptIds.length - 1] ?? []).toEqual([])
  })
})
