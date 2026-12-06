import { describe, expect, it } from "vitest"

import { buildProposeMemoryChangesTool } from "../../../../lib/propose-memory-changes.tool"
import { GptTokenizerCounter } from "./gpt-tokenizer-counter"
import {
  TokenUsageCalibrationCache,
  buildTokenCalibrationKey,
} from "./token-usage-calibration-cache"

const calibration = {
  getRatio: () => null,
  record: () => {},
  // S140-N1: the calibration port methods are required.
  getLastUsage: () => null,
  recordUsage: () => {},
}

const counter = () =>
  new GptTokenizerCounter(calibration as never)

const bound = (model: string, provider = "openai-compatible") =>
  counter().resolve({
    conversationId: "conv-1",
    provider,
    model,
    instanceId: null,
  })

const referenceChat = {
  system: "You are a helpful assistant.",
  messages: [
    { role: "user", content: "Hola, ¿cómo estás?" },
    { role: "assistant", content: "Bien, gracias." },
  ],
}

describe("S139 GptTokenizerCounter golden counts", () => {
  it("S139-EXACT-1: countText matches the hardcoded o200k_base golden corpus", () => {
    const gpt4o = bound("gpt-4o")

    expect(gpt4o.info.family).toBe("o200k_base")
    expect(gpt4o.info.source).toBe("exact")

    expect(gpt4o.countText("Hola mundo")).toBe(2)
    expect(gpt4o.countText("a".repeat(300))).toBe(38)
    expect(gpt4o.countText("«¡¿—…»")).toBe(6)
    expect(gpt4o.countText("El dragón escupe fuego.")).toBe(7)
    expect(gpt4o.countText("龙在森林里飞翔。")).toBe(7)
    expect(gpt4o.countText("ドラゴンが森を飛ぶ。")).toBe(9)
    expect(gpt4o.countText("용이 숲을 난다.")).toBe(8)
    expect(gpt4o.countText("التنين يطير في الغابة.")).toBe(9)
    expect(gpt4o.countText("hola 🙂")).toBe(2)
    expect(gpt4o.countText("😀😀")).toBe(2)
    expect(gpt4o.countText("const x = 42")).toBe(5)
  })

  it("S139-EXACT-1: countText matches the hardcoded cl100k_base golden corpus", () => {
    const gpt35 = bound("gpt-3.5-turbo")

    expect(gpt35.info.family).toBe("cl100k_base")
    expect(gpt35.info.source).toBe("exact")

    expect(gpt35.countText("Hola mundo")).toBe(2)
    expect(gpt35.countText("a".repeat(300))).toBe(38)
    expect(gpt35.countText("«¡¿—…»")).toBe(6)
    expect(gpt35.countText("El dragón escupe fuego.")).toBe(8)
    expect(gpt35.countText("龙在森林里飞翔。")).toBe(14)
    expect(gpt35.countText("ドラゴンが森を飛ぶ。")).toBe(14)
    expect(gpt35.countText("용이 숲을 난다.")).toBe(9)
    expect(gpt35.countText("التنين يطير في الغابة.")).toBe(14)
    expect(gpt35.countText("hola 🙂")).toBe(3)
    expect(gpt35.countText("😀😀")).toBe(4)
    expect(gpt35.countText("const x = 42")).toBe(5)
  })

  it("S139-EXACT-1: countPrompt includes chat overhead and the real memory tool", () => {
    const gpt4o = bound("gpt-4o")
    const tool = buildProposeMemoryChangesTool()

    expect(
      gpt4o.countPrompt(referenceChat.system, referenceChat.messages),
    ).toBe(31)
    expect(
      gpt4o.countPrompt(referenceChat.system, referenceChat.messages, [tool]),
    ).toBe(292)
  })

  it("S140-HARMONY-1: gpt-oss-20b pins the o200k_harmony golden counts", () => {
    const harmony = bound("gpt-oss-20b")
    const tool = buildProposeMemoryChangesTool()

    expect(harmony.info.family).toBe("o200k_harmony")
    expect(harmony.info.source).toBe("exact")

    // Verified once against gpt-tokenizer@4.1.2; never regenerate these from
    // the counter under test.
    expect(harmony.countText("Hola mundo")).toBe(2)
    expect(harmony.countText("«¡¿—…»")).toBe(6)
    expect(harmony.countText("El dragón escupe fuego.")).toBe(7)
    expect(harmony.countText("龙在森林里飞翔。")).toBe(7)
    expect(harmony.countText("ドラゴンが森を飛ぶ。")).toBe(9)
    expect(harmony.countText("용이 숲을 난다.")).toBe(8)
    expect(harmony.countText("التنين يطير في الغابة.")).toBe(9)
    expect(harmony.countText("hola 🙂")).toBe(2)
    expect(harmony.countText("😀😀")).toBe(2)
    expect(harmony.countText("const x = 42")).toBe(5)

    expect(
      harmony.countPrompt(referenceChat.system, referenceChat.messages),
    ).toBe(31)
    expect(
      harmony.countPrompt(referenceChat.system, referenceChat.messages, [tool]),
    ).toBe(292)
  })

  it("S139-EXACT-1: gpt-3.5-turbo uses countChatCompletionTokens and stays deterministic", () => {
    const gpt35 = bound("gpt-3.5-turbo")
    const tool = buildProposeMemoryChangesTool()

    // gpt-3.5-turbo exports countChatCompletionTokens, so this path does not
    // fall back to encodeChat+tools; the counts only need to be stable.
    const withoutTools = gpt35.countPrompt(
      referenceChat.system,
      referenceChat.messages,
    )
    const withTools = gpt35.countPrompt(
      referenceChat.system,
      referenceChat.messages,
      [tool],
    )

    expect(withoutTools).toBeGreaterThan(0)
    expect(withTools).toBeGreaterThan(withoutTools)
    expect(
      gpt35.countPrompt(referenceChat.system, referenceChat.messages, [tool]),
    ).toBe(withTools)
  })

  it("S139-EXACT-1: countMessage is additive (text plus a fixed overhead)", () => {
    const gpt4o = bound("gpt-4o")
    const message = { role: "user", content: "Hola mundo" }

    expect(gpt4o.countMessage(message)).toBe(
      gpt4o.countText(message.content) +
        gpt4o.countMessage({ role: message.role, content: "" }),
    )
  })

  it("S139-EXACT-1: countMessages and countPrompt are deterministic", () => {
    const gpt4o = bound("gpt-4o")

    expect(gpt4o.countMessages(referenceChat.messages)).toBe(
      gpt4o.countMessages(referenceChat.messages),
    )
    expect(
      gpt4o.countPrompt(referenceChat.system, referenceChat.messages),
    ).toBe(
      gpt4o.countPrompt(referenceChat.system, referenceChat.messages),
    )
  })

  it("S139-CAL-3: raw estimates keep the real loop at R, not sqrt(R)", () => {
    const cache = new TokenUsageCalibrationCache()
    const counter = new GptTokenizerCounter(cache)
    const ctx = {
      conversationId: "conv-cal",
      provider: "ollama",
      model: "llama3",
      instanceId: null,
    }
    const key = buildTokenCalibrationKey(
      ctx.conversationId,
      ctx.provider,
      ctx.instanceId,
      ctx.model,
    )
    const messages = [{ role: "user", content: "hola mundo" }]

    for (let index = 0; index < 10; index += 1) {
      const raw = counter
        .resolve(ctx)
        .countPromptRaw?.(referenceChat.system, messages)
      expect(raw).toBeGreaterThan(0)
      cache.record(key, Math.round(raw! * 1.6), raw!)
    }

    const ratio = cache.getRatio(key)
    expect(ratio).not.toBeNull()
    // Feeding the calibrated estimate would settle near sqrt(1.6) = 1.26.
    expect(ratio!).toBeGreaterThan(1.6 * 0.95)
    expect(ratio!).toBeLessThan(1.6 * 1.05)
  })
})
