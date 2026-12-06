import { describe, expect, it } from "vitest"

import {
  estimateContextTokens,
  estimateMessagesTokens,
  estimateTextTokens,
} from "@workspace/shared/lib/token-estimate"

/**
 * S139 adds the script-aware fallback. It is loaded dynamically so the legacy
 * S121/S122 assertions below keep running (and passing) before the function
 * exists; the new assertions fail on the missing export instead.
 */
const loadScriptAware = async (): Promise<(text: string) => number> => {
  const mod = await import("@workspace/shared/lib/token-estimate")
  const fn = (
    mod as unknown as { estimateScriptAwareTokens?: (text: string) => number }
  ).estimateScriptAwareTokens
  if (!fn) {
    throw new Error("estimateScriptAwareTokens is not exported yet")
  }
  return fn
}

describe("token estimate", () => {
  it("over-estimates text with the conservative heuristic", () => {
    expect(estimateTextTokens("")).toBe(0)
    expect(estimateTextTokens("a".repeat(300))).toBe(110)
    expect(estimateTextTokens("Hola mundo")).toBe(4)
  })

  it("adds per-message overhead", () => {
    expect(
      estimateMessagesTokens([
        { content: "a".repeat(30) },
        { content: "b".repeat(30) },
      ]),
    ).toBe(30)
  })

  it("builds the full context estimate with the reply reserve", () => {
    const result = estimateContextTokens({
      systemPrompt: "a".repeat(300),
      messages: [{ content: "b".repeat(30) }],
      outputReserve: 1000,
      contextWindow: 4000,
    })

    expect(result).toEqual({
      systemTokens: 110,
      messageTokens: 15,
      toolTokens: 0,
      inputTokens: 125,
      outputReserve: 1000,
      totalTokens: 1125,
      contextWindow: 4000,
      contextPercent: 28,
    })
  })

  it("keeps the percentage null without a window", () => {
    const result = estimateContextTokens({
      systemPrompt: "hello",
      messages: [],
      outputReserve: 10,
      contextWindow: null,
    })

    expect(result.contextWindow).toBeNull()
    expect(result.contextPercent).toBeNull()
  })
})

describe("S139 script-aware token estimate", () => {
  it("S139-SH-1: keeps Latin text and typographic punctuation bit-identical", async () => {
    const estimateScriptAwareTokens = await loadScriptAware()

    for (const text of ["Hola mundo", "a".repeat(300), "«¡¿—…»"]) {
      expect(estimateScriptAwareTokens(text)).toBe(estimateTextTokens(text))
    }
  })

  it("S139-SH-2: detects emoji before Common and keeps the Latin baseline", async () => {
    const estimateScriptAwareTokens = await loadScriptAware()

    // "hola " is 5 simple chars -> ceil(5 * 11 / 30) = 2, plus one emoji at 3.
    expect(estimateScriptAwareTokens("hola 🙂")).toBe(5)
    expect(estimateScriptAwareTokens("😀😀")).toBe(6)
  })

  it("S139-SH-4: is conservative for CJK against cl100k (14 golden tokens)", async () => {
    const estimateScriptAwareTokens = await loadScriptAware()

    // cl100k counts this as 14 tokens; 1/char would return 9.
    expect(estimateScriptAwareTokens("龙在森林里飞翔。")).toBeGreaterThanOrEqual(
      14,
    )
  })
})
