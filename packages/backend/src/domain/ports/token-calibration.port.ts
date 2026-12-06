import type { ObservedUsage } from "@workspace/shared/types/tokenizer"

export interface TokenCalibrationPort {
  /** Smoothed observed/estimated ratio for a key; null when never observed. */
  getRatio(key: string): number | null
  /** Records one provider observation and updates the smoothed ratio. */
  record(
    key: string,
    observedPromptTokens: number,
    estimatedPromptTokens: number,
  ): void
  /** Latest provider usage per conversation, for the manifest and preview. */
  getLastUsage?(conversationId: string): ObservedUsage | null
  recordUsage?(conversationId: string, usage: ObservedUsage): void
}
