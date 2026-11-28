/**
 * S139 tokenizer eval fixtures.
 *
 * Golden counts are literal values verified once against the official OpenAI
 * tokenizer (tiktoken) and `gpt-tokenizer@4.1.2`. Never regenerate them by
 * calling the code under test: that would make the eval tautological.
 */
export interface GoldenTextCase {
  text: string
  o200k_base: number
  cl100k_base: number
}

export const GOLDEN_CORPUS: GoldenTextCase[] = [
  { text: "Hola mundo", o200k_base: 2, cl100k_base: 2 },
  { text: "a".repeat(300), o200k_base: 38, cl100k_base: 38 },
  { text: "«¡¿—…»", o200k_base: 6, cl100k_base: 6 },
  { text: "El dragón escupe fuego.", o200k_base: 7, cl100k_base: 8 },
  { text: "龙在森林里飞翔。", o200k_base: 7, cl100k_base: 14 },
  { text: "ドラゴンが森を飛ぶ。", o200k_base: 9, cl100k_base: 14 },
  { text: "용이 숲을 난다.", o200k_base: 8, cl100k_base: 9 },
  { text: "التنين يطير في الغابة.", o200k_base: 9, cl100k_base: 14 },
  { text: "hola 🙂", o200k_base: 2, cl100k_base: 3 },
  { text: "😀😀", o200k_base: 2, cl100k_base: 4 },
  { text: "const x = 42", o200k_base: 5, cl100k_base: 5 },
]

export const REFERENCE_CHAT = {
  system: "You are a helpful assistant.",
  messages: [
    { role: "user", content: "Hola, ¿cómo estás?" },
    { role: "assistant", content: "Bien, gracias." },
  ],
}

export const GOLDEN_CHAT = {
  o200k_base: {
    withoutTools: 31,
    withTools: 292,
  },
  cl100k_base: {
    withoutTools: 36,
  },
}

export const MODEL_MAPPING_CASES: Array<{
  provider: string
  model: string
  family:
    | "o200k_base"
    | "o200k_harmony"
    | "cl100k_base"
    | "p50k_base"
    | "r50k_base"
    | null
}> = [
  { provider: "openai-compatible", model: "gpt-4o", family: "o200k_base" },
  { provider: "openai-compatible", model: "gpt-4.1", family: "o200k_base" },
  { provider: "openai-compatible", model: "gpt-5", family: "o200k_base" },
  { provider: "openai-compatible", model: "chatgpt-4o-latest", family: "o200k_base" },
  { provider: "openai-compatible", model: "o1-preview", family: "o200k_base" },
  { provider: "openai-compatible", model: "o3-mini", family: "o200k_base" },
  { provider: "openai-compatible", model: "o4-mini", family: "o200k_base" },
  { provider: "openai-compatible", model: "gpt-oss-20b", family: "o200k_harmony" },
  { provider: "openai-compatible", model: "gpt-4", family: "cl100k_base" },
  { provider: "openai-compatible", model: "gpt-3.5-turbo", family: "cl100k_base" },
  { provider: "openai-compatible", model: "text-davinci-003", family: "p50k_base" },
  { provider: "openai-compatible", model: "text-ada-001", family: "r50k_base" },
  { provider: "ollama", model: "llama3", family: null },
  { provider: "ollama", model: "qwen2.5", family: null },
  { provider: "openai-compatible", model: "mistral", family: null },
]

export const MULTILINGUAL_SAMPLES = [
  "龙在森林里飞翔。",
  "ドラゴンが森を飛ぶ。",
  "용이 숲을 난다.",
  "التنين يطير في الغابة.",
  "hola 🙂",
  "😀😀",
]

export { buildProposeMemoryChangesTool } from "../../src/lib/propose-memory-changes.tool"
