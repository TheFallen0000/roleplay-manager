import { describe, expect, it } from "vitest"

import { resolveFamily } from "./model-encoding"

describe("S139 model-encoding", () => {
  it("S139-MAP-1: maps the OpenAI families from the approved prefix table", () => {
    const cases: Array<[string, string, string | null]> = [
      ["openai-compatible", "gpt-4o", "o200k_base"],
      ["openai-compatible", "gpt-4o-mini", "o200k_base"],
      ["openai-compatible", "gpt-4.1-mini", "o200k_base"],
      ["openai-compatible", "gpt-5", "o200k_base"],
      ["openai-compatible", "chatgpt-4o-latest", "o200k_base"],
      ["openai-compatible", "o1-preview", "o200k_base"],
      ["openai-compatible", "o3-mini", "o200k_base"],
      ["openai-compatible", "o4-mini", "o200k_base"],
      ["openai-compatible", "gpt-oss-20b", "o200k_harmony"],
      ["openai-compatible", "gpt-4", "cl100k_base"],
      ["openai-compatible", "gpt-4-turbo", "cl100k_base"],
      ["openai-compatible", "gpt-3.5-turbo", "cl100k_base"],
      ["openai-compatible", "text-davinci-003", "p50k_base"],
      ["openai-compatible", "text-davinci-002", "p50k_base"],
      ["openai-compatible", "code-davinci-002", "p50k_base"],
      ["openai-compatible", "text-davinci-001", "r50k_base"],
      ["openai-compatible", "text-ada-001", "r50k_base"],
      ["openai-compatible", "text-babbage-001", "r50k_base"],
      ["openai-compatible", "text-curie-001", "r50k_base"],
    ]

    for (const [provider, model, family] of cases) {
      expect(resolveFamily(provider, model), `${provider}/${model}`).toBe(
        family,
      )
    }
  })

  it("S139-MAP-1: lets the most specific prefix win (gpt-4o/gpt-4.1 before gpt-4)", () => {
    expect(resolveFamily("openai-compatible", "gpt-4o-mini")).toBe(
      "o200k_base",
    )
    expect(resolveFamily("openai-compatible", "gpt-4.1")).toBe("o200k_base")
    expect(resolveFamily("openai-compatible", "gpt-4-0613")).toBe(
      "cl100k_base",
    )
  })

  it("S139-MAP-1: returns null for Ollama and open-weight models", () => {
    for (const [provider, model] of [
      ["ollama", "llama3"],
      ["ollama", "qwen2.5"],
      ["ollama", "gpt-4o"],
      ["openai-compatible", "llama3"],
      ["openai-compatible", "qwen2.5"],
      ["openai-compatible", "mistral"],
    ] as const) {
      expect(resolveFamily(provider, model), `${provider}/${model}`).toBeNull()
    }
  })
})
