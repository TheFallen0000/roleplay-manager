import { describe, expect, it } from "vitest"

import type { TokenCalibrationPort } from "../../../../domain/ports/token-calibration.port"
import {
  TokenUsageCalibrationCache,
  buildTokenCalibrationKey,
} from "./token-usage-calibration-cache"

const buildCache = () => {
  let now = Date.parse("2026-11-28T12:00:00.000Z")
  const cache = new TokenUsageCalibrationCache({ now: () => now })
  return {
    cache,
    advance: (ms: number) => {
      now += ms
    },
  }
}

const key = buildTokenCalibrationKey("conv-1", "ollama", "inst-1", "llama3")

const recordRatio = (
  cache: TokenUsageCalibrationCache,
  ratio: number,
  times = 1,
  recordKey = key,
) => {
  for (let index = 0; index < times; index += 1) {
    cache.record(recordKey, Math.round(100 * ratio), 100)
  }
}

describe("S139 TokenUsageCalibrationCache", () => {
  it("S139-CAL-1: builds the conversation:provider:instance:model key", () => {
    expect(key).toBe("conv-1:ollama:inst-1:llama3")
  })

  it("S139-CAL-1: EWMA converges to a 1.6 ratio within 5% after 10 observations", () => {
    const { cache } = buildCache()

    recordRatio(cache, 1.6, 10)

    const ratio = cache.getRatio(key)
    expect(ratio).not.toBeNull()
    expect(ratio!).toBeGreaterThan(1.6 * 0.95)
    expect(ratio!).toBeLessThan(1.6 * 1.05)
  })

  it("S139-CAL-1: a single observation does not jump to the observed ratio", () => {
    const { cache } = buildCache()

    recordRatio(cache, 1.6, 1)

    const ratio = cache.getRatio(key)
    // Seed 1.0 with alpha 0.3 -> 1.18, not 1.6.
    expect(ratio!).toBeGreaterThan(1.1)
    expect(ratio!).toBeLessThan(1.3)
  })

  it("S139-CAL-1: clamps extreme ratios into [0.5, 2.0]", () => {
    const { cache } = buildCache()
    const highKey = buildTokenCalibrationKey("conv-1", "ollama", null, "high")
    const lowKey = buildTokenCalibrationKey("conv-1", "ollama", null, "low")

    recordRatio(cache, 10, 40, highKey)
    recordRatio(cache, 0.01, 40, lowKey)

    expect(cache.getRatio(highKey)!).toBeLessThanOrEqual(2)
    expect(cache.getRatio(highKey)!).toBeGreaterThan(1.9)
    expect(cache.getRatio(lowKey)!).toBeGreaterThanOrEqual(0.5)
    expect(cache.getRatio(lowKey)!).toBeLessThan(0.6)
  })

  it("S139-CAL-1: a different key has no ratio", () => {
    const { cache } = buildCache()
    recordRatio(cache, 1.6, 10)

    expect(
      cache.getRatio(
        buildTokenCalibrationKey("conv-2", "ollama", "inst-1", "llama3"),
      ),
    ).toBeNull()
  })

  it("S139-CAL-1: uses the injected clock instead of wall time", () => {
    const { cache, advance } = buildCache()
    recordRatio(cache, 1.6, 1)
    const first = cache.getRatio(key)
    advance(60_000)
    recordRatio(cache, 1.6, 1)

    expect(first).not.toBeNull()
    expect(cache.getRatio(key)).not.toBe(first)
  })

  it("S140-N1: getLastUsage and recordUsage are required port methods", () => {
    // @ts-expect-error S140-N1: a partial port without getLastUsage/recordUsage is invalid
    const partial: TokenCalibrationPort = { getRatio: () => null, record: () => {} }

    expect(partial.getRatio("missing")).toBeNull()
  })
})
