import { describe, expect, it } from "vitest"

import { estimateContextTokens } from "@workspace/shared/lib/token-estimate"

import { createLegacyBoundTokenCounter } from "../../test-utils/tokenizer"
import { estimateContextWithCounter } from "./estimate-context-with-counter"

const messages = [
  { role: "user" as const, content: "Hello there" },
  { role: "assistant" as const, content: "Hello! How can I help?" },
]

const counter = {
  info: {
    family: "o200k_base" as const,
    source: "exact" as const,
    model: "gpt-4o",
    calibrationFactor: null,
  },
  countText: () => 100,
  countMessage: () => 30,
  countMessages: () => 150,
  countPrompt: () => 500,
}

describe("S139 estimateContextWithCounter", () => {
  it("S139-CTX-1: derives input, tool and total tokens from the bound counter", () => {
    const result = estimateContextWithCounter({
      counter: counter as never,
      systemPrompt: "System",
      messages,
      tools: [{ type: "function", function: { name: "tool" } }] as never,
      outputReserve: 1_000,
      contextWindow: 4_000,
    })

    expect(result.systemTokens).toBe(100)
    expect(result.messageTokens).toBe(150)
    expect(result.inputTokens).toBe(500)
    // toolTokens = max(0, input - system - messages) = 250.
    expect(result.toolTokens).toBe(250)
    expect(result.outputReserve).toBe(1_000)
    expect(result.totalTokens).toBe(1_500)
    expect(result.contextPercent).toBe(38)
    expect(result.contextWindow).toBe(4_000)
  })

  it("S139-CTX-1: keeps toolTokens at zero when the counter ignores tools", () => {
    const legacy = createLegacyBoundTokenCounter()
    const result = estimateContextWithCounter({
      counter: legacy as never,
      systemPrompt: "System",
      messages,
      tools: [{ type: "function", function: { name: "tool" } }] as never,
      outputReserve: 1_000,
      contextWindow: 4_000,
    })
    const expected = estimateContextTokens({
      systemPrompt: "System",
      messages,
      outputReserve: 1_000,
      contextWindow: 4_000,
    })

    expect(result.toolTokens).toBe(0)
    expect(result.inputTokens).toBe(expected.inputTokens)
    expect(result.totalTokens).toBe(expected.totalTokens)
    expect(result.contextPercent).toBe(expected.contextPercent)
  })

  it("S139-CTX-1: clamps a negative reserve and rounds the percentage", () => {
    const result = estimateContextWithCounter({
      counter: counter as never,
      systemPrompt: "System",
      messages,
      outputReserve: -50,
      contextWindow: 2_000,
    })

    expect(result.outputReserve).toBe(0)
    expect(result.totalTokens).toBe(500)
    expect(result.contextPercent).toBe(25)
  })

  it("S139-CTX-1: keeps the percentage null without a window", () => {
    const result = estimateContextWithCounter({
      counter: counter as never,
      systemPrompt: "System",
      messages,
      outputReserve: 10,
      contextWindow: null,
    })

    expect(result.contextWindow).toBeNull()
    expect(result.contextPercent).toBeNull()
  })
})
