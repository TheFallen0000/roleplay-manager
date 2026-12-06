import { describe, expect, it } from "vitest"

import { resolveContextBudget } from "@workspace/shared/lib/context-policy"
import {
  estimateScriptAwareTokens,
  estimateTextTokens,
} from "@workspace/shared/lib/token-estimate"

import { estimateContextWithCounter } from "../src/application/services/estimate-context-with-counter"
import { selectMemoriesForPrompt } from "../src/application/services/memory-retrieval.service"
import { Conversation } from "../src/domain/entities/conversation.entity"
import { Memory } from "../src/domain/entities/memory.entity"
import { Message } from "../src/domain/entities/message.entity"
import { GptTokenizerCounter } from "../src/infrastructure/adapters/secondary/tokenizer/gpt-tokenizer-counter"
import { resolveFamily } from "../src/infrastructure/adapters/secondary/tokenizer/model-encoding"
import {
  TokenUsageCalibrationCache,
  buildTokenCalibrationKey,
} from "../src/infrastructure/adapters/secondary/tokenizer/token-usage-calibration-cache"
import { memoryRetrievalFixtures } from "./fixtures/memory-retrieval"
import {
  GOLDEN_CHAT,
  GOLDEN_CORPUS,
  MODEL_MAPPING_CASES,
  MULTILINGUAL_SAMPLES,
  REFERENCE_CHAT,
  buildProposeMemoryChangesTool,
} from "./fixtures/tokenizer"

const now = new Date("2026-11-28T12:00:00.000Z")

const counter = () => new GptTokenizerCounter(new TokenUsageCalibrationCache() as never)

const bound = (model: string, provider = "openai-compatible") =>
  counter().resolve({
    conversationId: "conv-eval",
    provider,
    model,
    instanceId: null,
  })

const metrics = (relevantIds: string[], irrelevantIds: string[], includedIds: string[]) => {
  const included = new Set(includedIds)
  const relevant = new Set(relevantIds)
  const irrelevant = new Set(irrelevantIds)
  const hits = [...relevant].filter((id) => included.has(id)).length
  const noise = [...included].filter((id) => irrelevant.has(id)).length
  return {
    recall: relevant.size === 0 ? 1 : hits / relevant.size,
    irrelevantRate: included.size === 0 ? 0 : noise / included.size,
  }
}

describe("S139 tokenizer eval", () => {
  it("S139-EVAL-1: golden OpenAI counts are exact", () => {
    const gpt4o = bound("gpt-4o")
    const gpt35 = bound("gpt-3.5-turbo")

    for (const item of GOLDEN_CORPUS) {
      expect(gpt4o.countText(item.text), `o200k ${item.text}`).toBe(
        item.o200k_base,
      )
      expect(gpt35.countText(item.text), `cl100k ${item.text}`).toBe(
        item.cl100k_base,
      )
    }

    const tool = buildProposeMemoryChangesTool()
    expect(
      gpt4o.countPrompt(REFERENCE_CHAT.system, REFERENCE_CHAT.messages),
    ).toBe(GOLDEN_CHAT.o200k_base.withoutTools)
    expect(
      gpt4o.countPrompt(REFERENCE_CHAT.system, REFERENCE_CHAT.messages, [tool]),
    ).toBe(GOLDEN_CHAT.o200k_base.withTools)
    expect(
      gpt35.countPrompt(REFERENCE_CHAT.system, REFERENCE_CHAT.messages),
    ).toBe(GOLDEN_CHAT.cl100k_base.withoutTools)
  })

  it("S139-EVAL-1: maps every provider/model case", () => {
    for (const item of MODEL_MAPPING_CASES) {
      expect(
        resolveFamily(item.provider, item.model),
        `${item.provider}/${item.model}`,
      ).toBe(item.family)
    }
  })

  it("S139-EVAL-1: calibration converges within 5% after 10 observations", () => {
    const cache = new TokenUsageCalibrationCache({ now: () => now.getTime() })
    const key = buildTokenCalibrationKey(
      "conv-eval",
      "ollama",
      null,
      "llama3",
    )
    for (let index = 0; index < 10; index += 1) {
      cache.record(key, 160, 100)
    }

    const ratio = cache.getRatio(key)
    expect(ratio).not.toBeNull()
    expect(ratio!).toBeGreaterThan(1.6 * 0.95)
    expect(ratio!).toBeLessThan(1.6 * 1.05)

    const calibrated = new GptTokenizerCounter(cache).resolve({
      conversationId: "conv-eval",
      provider: "ollama",
      model: "llama3",
      instanceId: null,
    })
    expect(calibrated.info.source).toBe("calibrated")
    expect(calibrated.info.calibrationFactor!).toBeCloseTo(ratio!, 5)
  })

  it("S139-EVAL-1: observed usage never adds to the same prompt estimate", () => {
    const gpt4o = bound("gpt-4o")
    const tool = buildProposeMemoryChangesTool()
    const estimate = estimateContextWithCounter({
      counter: gpt4o,
      systemPrompt: REFERENCE_CHAT.system,
      messages: REFERENCE_CHAT.messages,
      tools: [tool],
      outputReserve: 100,
      contextWindow: 8_000,
    })
    const promptTokens = gpt4o.countPrompt(
      REFERENCE_CHAT.system,
      REFERENCE_CHAT.messages,
      [tool],
    )

    expect(estimate.inputTokens).toBe(promptTokens)
    expect(estimate.inputTokens).not.toBe(promptTokens + 120)
  })

  it("S139-EVAL-1: the multilingual fallback is conservative and Latin is bit-identical", () => {
    const gpt4o = bound("gpt-4o")
    const gpt35 = bound("gpt-3.5-turbo")

    for (const sample of MULTILINGUAL_SAMPLES) {
      expect(estimateScriptAwareTokens(sample)).toBeGreaterThanOrEqual(
        gpt4o.countText(sample),
      )
      expect(estimateScriptAwareTokens(sample)).toBeGreaterThanOrEqual(
        gpt35.countText(sample),
      )
    }

    for (const text of ["Hola mundo", "a".repeat(300), "«¡¿—…»"]) {
      expect(estimateScriptAwareTokens(text)).toBe(estimateTextTokens(text))
    }
  })

  it("S139-EVAL-1: a 4000-token window has zero overflow with many memories and tools", () => {
    const conversation = Conversation.create({
      id: "conv-eval",
      versionId: "ver-eval",
      title: null,
      titleSource: null,
      model: "gpt-4o",
      provider: "openai-compatible",
      providerInstanceId: null,
      recentMessageCount: 20,
      summaryFrequency: 20,
      contextWindow: 4_000,
      maxTokens: 1_024,
      contextPolicy: "balanced",
      temperature: 0.7,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      stopSequences: [],
      memoryProposalMode: "auto",
      createdAt: now,
      updatedAt: now,
    })
    const memories = Array.from({ length: 24 }, (_, index) =>
      Memory.reconstruct({
        id: `mem-${String(index).padStart(2, "0")}`,
        conversationId: conversation.id,
        actor: "Lyra",
        title: `Recuerdo ${index}`,
        description: "Un detalle largo que ocupa tokens en la sección. ".repeat(6),
        priority: 9,
        type: "fact",
        createdBy: "assistant",
        updatedBy: "system",
        createdAt: now,
        updatedAt: now,
      }),
    )
    const messages = Array.from({ length: 4 }, (_, index) =>
      Message.create({
        id: `msg-${index}`,
        conversationId: conversation.id,
        role: index % 2 === 0 ? "user" : "assistant",
        content: "Una línea corta de la escena.",
        position: index,
        alternatives: [],
        alternativesCursor: 0,
        createdAt: now,
        editedAt: null,
      }),
    )
    const gpt4o = bound("gpt-4o")
    const selection = selectMemoriesForPrompt({
      conversation,
      memories,
      messages: messages
        .filter((message) => message.role === "user")
        .map((message) => ({ role: "user", createdAt: message.createdAt })),
      pendingMessage: "",
      mainActors: ["Lyra"],
      countText: (text: string) => gpt4o.countText(text),
    } as never)
    const tool = buildProposeMemoryChangesTool()
    const plan = resolveContextBudget({
      policy: "balanced",
      contextWindow: 4_000,
      workingWindow: null,
      maxTokens: 1_024,
    })
    const systemPrompt = "Ficha del personaje y resumen de la escena."
    const lorebook = "Entrada de lorebook activada."
    const estimate = estimateContextWithCounter({
      counter: gpt4o,
      systemPrompt: `${systemPrompt}\n${lorebook}`,
      messages: messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      tools: [tool],
      outputReserve: plan.outputReserve,
      contextWindow: 4_000,
    })
    const total =
      estimate.inputTokens + selection.tokens + plan.outputReserve

    expect(selection.tokens).toBeLessThanOrEqual(selection.budget)
    expect(total).toBeLessThanOrEqual(4_000)
  })

  it("S139-EVAL-1: counts, selection and calibration are deterministic", () => {
    const first = bound("gpt-4o")
    const second = bound("gpt-4o")

    expect(first.countPrompt(REFERENCE_CHAT.system, REFERENCE_CHAT.messages)).toBe(
      second.countPrompt(REFERENCE_CHAT.system, REFERENCE_CHAT.messages),
    )

    const fixture = memoryRetrievalFixtures[0]
    const input = {
      conversation: fixture.conversation,
      memories: fixture.memories,
      messages: fixture.messages
        .filter((message) => message.role === "user")
        .map((message) => ({ role: "user", createdAt: message.createdAt })),
      pendingMessage: fixture.pendingMessage.content,
      mainActors: [fixture.characterVersion.name, fixture.playerCharacter.name],
    }
    const a = selectMemoriesForPrompt(input)
    const b = selectMemoriesForPrompt(input)
    expect(b.memories.map((memory) => memory.id)).toEqual(
      a.memories.map((memory) => memory.id),
    )
    expect(b.selection).toEqual(a.selection)
  })

  it("S139-EVAL-1: the legacy counter keeps S136/S137 parity (0 diffs)", () => {
    for (const fixture of memoryRetrievalFixtures) {
      const input = {
        conversation: fixture.conversation,
        memories: fixture.memories,
        messages: fixture.messages
          .filter((message) => message.role === "user")
          .map((message) => ({ role: "user", createdAt: message.createdAt })),
        pendingMessage: fixture.pendingMessage.content,
        mainActors: [
          fixture.characterVersion.name,
          fixture.playerCharacter.name,
        ],
      }
      const today = selectMemoriesForPrompt(input)
      const legacy = selectMemoriesForPrompt({
        ...input,
        countText: (text: string) => estimateTextTokens(text),
      } as never)

      expect(legacy.memories.map((memory) => memory.id)).toEqual(
        today.memories.map((memory) => memory.id),
      )
      expect(legacy.selection).toEqual(today.selection)

      const { recall, irrelevantRate } = metrics(
        fixture.relevantIds,
        fixture.irrelevantIds,
        today.memories.map((memory) => memory.id),
      )
      expect(recall).toBeGreaterThanOrEqual(0.8)
      expect(irrelevantRate).toBeLessThanOrEqual(0.2)
    }
  })

  it("S139-EVAL-1: reports large-prompt latency without gating CI", () => {
    const gpt4o = bound("gpt-4o")
    const large = "x".repeat(200_000)
    const started = performance.now()
    const tokens = gpt4o.countText(large)
    const elapsed = performance.now() - started

    console.log(
      `[tokenizer] ${tokens} tokens in ${elapsed.toFixed(1)}ms for 200k chars`,
    )
    expect(tokens).toBeGreaterThan(0)
  })
})
