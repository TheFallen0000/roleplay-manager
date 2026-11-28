import type { ObservedUsage } from "@workspace/shared/types/tokenizer"

import type { TokenCalibrationPort } from "../../../../domain/ports/token-calibration.port"

const INITIAL_RATIO = 1
const EWMA_ALPHA = 0.3
const MIN_RATIO = 0.5
const MAX_RATIO = 2
const DEFAULT_MAX_ENTRIES = 256

export interface TokenUsageCalibrationCacheOptions {
  now?: () => number
  maxEntries?: number
}

export const buildTokenCalibrationKey = (
  conversationId: string,
  provider: string,
  instanceId: string | null | undefined,
  model: string | null | undefined,
): string =>
  [conversationId, provider, instanceId ?? "", model ?? ""].join(":")

/**
 * In-memory calibration state. The ratio is the smoothed observed/estimated
 * prompt-token relation; the latest observed usage is kept separately so it is
 * never added to the estimate of the prompt that produced it.
 */
export class TokenUsageCalibrationCache implements TokenCalibrationPort {
  private readonly ratios = new Map<string, number>()
  private readonly lastUsages = new Map<string, ObservedUsage>()
  private readonly now: () => number
  private readonly maxEntries: number

  constructor(options: TokenUsageCalibrationCacheOptions = {}) {
    this.now = options.now ?? Date.now
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  }

  getRatio(key: string): number | null {
    return this.ratios.get(key) ?? null
  }

  record(
    key: string,
    observedPromptTokens: number,
    estimatedPromptTokens: number,
  ): void {
    if (estimatedPromptTokens <= 0) return

    const instant = clamp(observedPromptTokens / estimatedPromptTokens)
    const previous = this.ratios.get(key) ?? INITIAL_RATIO
    const next = clamp(previous * (1 - EWMA_ALPHA) + instant * EWMA_ALPHA)

    this.touch(this.ratios, key, next)
  }

  getLastUsage(conversationId: string): ObservedUsage | null {
    return this.lastUsages.get(conversationId) ?? null
  }

  recordUsage(conversationId: string, usage: ObservedUsage): void {
    const normalized: ObservedUsage = {
      ...usage,
      at: usage.at || new Date(this.now()).toISOString(),
    }
    this.touch(this.lastUsages, conversationId, normalized)
  }

  private touch<T>(map: Map<string, T>, key: string, value: T): void {
    map.delete(key)
    map.set(key, value)

    while (map.size > this.maxEntries) {
      const oldest = map.keys().next()
      if (oldest.done) break
      map.delete(oldest.value)
    }
  }
}

const clamp = (value: number): number =>
  Math.min(MAX_RATIO, Math.max(MIN_RATIO, value))
