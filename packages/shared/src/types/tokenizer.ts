export type TokenizerFamily =
  | "o200k_base"
  | "o200k_harmony"
  | "cl100k_base"
  | "p50k_base"
  | "r50k_base"

export type TokenizerSource = "exact" | "calibrated" | "heuristic"

export interface TokenizerInfo {
  family: TokenizerFamily | null
  source: TokenizerSource
  model: string | null
  /** Multiplier applied to the heuristic estimate; null unless calibrated. */
  calibrationFactor: number | null
}

export interface ObservedUsage {
  promptTokens: number
  completionTokens: number
  source: "ollama" | "openai-compatible"
  at: string
}
