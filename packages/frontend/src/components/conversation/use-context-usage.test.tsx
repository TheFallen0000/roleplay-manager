import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { estimateTextTokens } from "@workspace/shared/lib/token-estimate"

import { useContextUsage } from "./use-context-usage"

const mocks = vi.hoisted(() => ({ getContextStats: vi.fn() }))

vi.mock("@/lib/api/context", () => ({
  getContextStats: mocks.getContextStats,
  getPromptContext: vi.fn(),
}))

const metadata = (tokenizer: Record<string, unknown> | null) => ({
  characterName: "Test",
  characterVersion: 1,
  summaryId: null,
  memoryCount: 0,
  recentMessageCount: 10,
  totalContextMessages: 10,
  totalCharacters: 0,
  systemTokens: 500,
  messageTokens: 500,
  toolTokens: 0,
  inputTokens: 1_000,
  outputReserve: 200,
  totalTokens: 1_200,
  contextWindow: 10_000,
  contextPercent: 12,
  compactionThreshold: 80,
  tokenizer,
})

describe("useContextUsage S139 draft calibration", () => {
  beforeEach(() => {
    mocks.getContextStats.mockReset()
  })

  it("S139-UI-2: applies the calibrated factor to the script-aware draft", async () => {
    mocks.getContextStats.mockResolvedValue(
      metadata({
        family: null,
        source: "calibrated",
        model: "llama3",
        calibrationFactor: 1.6,
      }),
    )
    const { result } = renderHook(() => useContextUsage("conv-1", "0"))

    await waitFor(() => expect(result.current.metadata).not.toBeNull())
    act(() => result.current.setDraft("hola"))

    // Latin text is bit-identical to the legacy heuristic: 2 tokens + 4
    // overhead = 6, calibrated by 1.6.
    const heuristic = estimateTextTokens("hola") + 4
    expect(result.current.draftTokens).toBeCloseTo(heuristic * 1.6)
  })

  it("S139-UI-2: keeps the heuristic draft without a calibrated tokenizer", async () => {
    mocks.getContextStats.mockResolvedValue(
      metadata({
        family: null,
        source: "heuristic",
        model: "llama3",
        calibrationFactor: null,
      }),
    )
    const { result } = renderHook(() => useContextUsage("conv-1", "0"))

    await waitFor(() => expect(result.current.metadata).not.toBeNull())
    act(() => result.current.setDraft("hola"))

    expect(result.current.draftTokens).toBe(estimateTextTokens("hola") + 4)
  })
})
