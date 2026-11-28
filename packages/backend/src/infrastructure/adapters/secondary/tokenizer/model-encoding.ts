import type { TokenizerFamily } from "@workspace/shared/types/tokenizer"

/**
 * Small, explicit family map. Specific prefixes come before broad ones so
 * `gpt-4o`/`gpt-4.1` win over `gpt-4`.
 */
const OPENAI_MODEL_PREFIXES: readonly (readonly [string, TokenizerFamily])[] = [
  ["gpt-4o", "o200k_base"],
  ["gpt-4.1", "o200k_base"],
  ["gpt-5", "o200k_base"],
  ["chatgpt-4o", "o200k_base"],
  ["o1", "o200k_base"],
  ["o3", "o200k_base"],
  ["o4", "o200k_base"],
  ["gpt-oss", "o200k_harmony"],
  ["gpt-4", "cl100k_base"],
  ["gpt-3.5", "cl100k_base"],
  ["text-davinci-002", "p50k_base"],
  ["text-davinci-003", "p50k_base"],
  ["code-davinci-", "p50k_base"],
  ["text-davinci-001", "r50k_base"],
  ["text-ada-", "r50k_base"],
  ["text-babbage-", "r50k_base"],
  ["text-curie-", "r50k_base"],
]

/**
 * Resolves the local tokenizer family for a provider/model pair. Only the
 * OpenAI-compatible provider may serve OpenAI models; Ollama always uses the
 * calibrated/heuristic fallback.
 */
export function resolveFamily(
  provider: string,
  model: string | null | undefined,
): TokenizerFamily | null {
  if (provider !== "openai-compatible" || !model) return null

  const normalized = model.trim().toLowerCase()
  if (!normalized) return null

  for (const [prefix, family] of OPENAI_MODEL_PREFIXES) {
    if (normalized.startsWith(prefix)) return family
  }

  return null
}
