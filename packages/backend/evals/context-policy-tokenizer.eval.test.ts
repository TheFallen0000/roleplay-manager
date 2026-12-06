import { describe, expect, it } from "vitest"

import { resolveContextBudget } from "@workspace/shared/lib/context-policy"

import { selectMemoriesForPrompt } from "../src/application/services/memory-retrieval.service"
import { GptTokenizerCounter } from "../src/infrastructure/adapters/secondary/tokenizer/gpt-tokenizer-counter"
import { TokenUsageCalibrationCache } from "../src/infrastructure/adapters/secondary/tokenizer/token-usage-calibration-cache"
import {
  contextPolicyFixtures,
  type ContextPolicyEvalFixture,
} from "./fixtures/context-policy"

const fixture = (name: string): ContextPolicyEvalFixture => {
  const found = contextPolicyFixtures.find((item) => item.name === name)
  if (!found) throw new Error(`Missing fixture: ${name}`)
  return found
}

const counter = new GptTokenizerCounter(
  new TokenUsageCalibrationCache() as never,
)
const bound = counter.resolve({
  conversationId: "conv-s140-cal",
  provider: "openai-compatible",
  model: "gpt-4o",
  instanceId: null,
})

const selectWithRealTokenizer = (items: ContextPolicyEvalFixture) =>
  selectMemoriesForPrompt({
    conversation: items.conversation,
    memories: items.memories,
    messages: [],
    pendingMessage: items.pendingMessage.content,
    mainActors: [items.character.name, items.playerCharacter.name],
    countText: (text) => bound.countText(text),
  })

const ids = (selection: ReturnType<typeof selectWithRealTokenizer>) =>
  selection.memories.map((memory) => memory.id)

const memoryBudget = (policy: "fast" | "balanced" | "deep") =>
  resolveContextBudget({
    policy,
    contextWindow: 8_000,
    workingWindow: null,
    maxTokens: null,
  }).memoryBudget

describe("S140 context policy eval with the real o200k tokenizer", () => {
  it("S140-CAL: fast/balanced/deep keep 10/21/32 memories inside 480/960/1440", () => {
    const fast = selectWithRealTokenizer(fixture("fast 8k many memories"))
    const balanced = selectWithRealTokenizer(
      fixture("balanced 8k many memories with summary"),
    )
    const deep = selectWithRealTokenizer(fixture("deep 8k many memories"))

    expect(memoryBudget("fast")).toBe(480)
    expect(memoryBudget("balanced")).toBe(960)
    expect(memoryBudget("deep")).toBe(1_440)

    expect(fast.memories).toHaveLength(10)
    expect(balanced.memories).toHaveLength(21)
    expect(deep.memories).toHaveLength(32)

    expect(fast.tokens).toBe(459)
    expect(balanced.tokens).toBe(932)
    expect(deep.tokens).toBe(1_405)

    expect(fast.tokens).toBeLessThanOrEqual(memoryBudget("fast"))
    expect(balanced.tokens).toBeLessThanOrEqual(memoryBudget("balanced"))
    expect(deep.tokens).toBeLessThanOrEqual(memoryBudget("deep"))

    // The caps cut a stable score order, so every shorter list is a prefix.
    expect(ids(balanced).slice(0, fast.memories.length)).toEqual(ids(fast))
    expect(ids(deep).slice(0, balanced.memories.length)).toEqual(
      ids(balanced),
    )
  })
})
