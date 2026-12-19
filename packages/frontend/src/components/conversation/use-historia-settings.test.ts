import { act, renderHook } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import type { ConversationDetail } from "@workspace/shared/types/conversation"

import { useHistoriaSettings } from "./use-historia-settings"

const baseConversation = (
  overrides: Partial<ConversationDetail> = {},
): ConversationDetail => ({
  id: "conv-1",
  characterId: "char-1",
  characterName: "Test",
  profileImageAssetId: null,
  title: null,
  titleSource: null,
  model: null,
  provider: "ollama",
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  contextWindow: 8_000,
  workingWindow: null,
  compactionThreshold: 80,
  compactionThresholdExplicit: false,
  memoryOverride: null,
  summaryOutputOverride: null,
  summaryMemoryOverride: null,
  contextPolicy: "balanced",
  temperature: null,
  maxTokens: null,
  topP: null,
  frequencyPenalty: null,
  presencePenalty: null,
  stopSequences: [],
  memoryProposalMode: "auto",
  customProfileImageAssetId: null,
  backgroundImageAssetId: null,
  backgroundFit: "cover",
  backgroundScrim: 0,
  messageStyle: "bubble",
  characterDialogueColor: null,
  userDialogueColor: null,
  playerCharacterId: null,
  memoryDecayMode: "silent",
  memoryDecayThreshold: 3,
  memoryDecayAgeThreshold: 30,
  memoryDecaySpeed: 10,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  messages: [],
  messagesHasMore: false,
  messagesNextCursor: null,
  ...overrides,
})

describe("useHistoriaSettings context overrides", () => {
  it("initializes the override and flag state from the conversation", () => {
    const { result } = renderHook(() =>
      useHistoriaSettings(
        baseConversation({
          compactionThreshold: 85,
          compactionThresholdExplicit: true,
          memoryOverride: 700,
          summaryOutputOverride: null,
          summaryMemoryOverride: 300,
        }),
      ),
    )

    expect(result.current.compactionThresholdExplicit).toBe(true)
    expect(result.current.memoryOverride).toBe(700)
    expect(result.current.summaryOutputOverride).toBeNull()
    expect(result.current.summaryMemoryOverride).toBe(300)
    expect(result.current.buildUpdate().settings).toEqual({})
  })

  it("sends only the changed override and sends null on reset", () => {
    const { result } = renderHook(() =>
      useHistoriaSettings(
        baseConversation({
          memoryOverride: 700,
          summaryOutputOverride: null,
          summaryMemoryOverride: null,
        }),
      ),
    )

    act(() => result.current.setMemoryOverride(null))
    expect(result.current.buildUpdate().settings).toEqual({
      memoryOverride: null,
    })

    act(() => result.current.setSummaryOutputOverride(450))
    expect(result.current.buildUpdate().settings).toEqual({
      memoryOverride: null,
      summaryOutputOverride: 450,
    })
  })

  it("sends false when resetting the explicit threshold flag", () => {
    const { result } = renderHook(() =>
      useHistoriaSettings(
        baseConversation({
          compactionThreshold: 85,
          compactionThresholdExplicit: true,
        }),
      ),
    )

    act(() => result.current.setCompactionThresholdExplicit(false))

    expect(result.current.buildUpdate().settings).toEqual({
      compactionThresholdExplicit: false,
    })
  })

  it("resets every Historia value back to the canonical defaults", () => {
    const { result } = renderHook(() =>
      useHistoriaSettings(
        baseConversation({
          contextPolicy: "deep",
          compactionThreshold: 85,
          compactionThresholdExplicit: true,
          memoryOverride: 700,
          summaryOutputOverride: 400,
          summaryMemoryOverride: 300,
        }),
      ),
    )

    act(() => result.current.reset())

    expect(result.current.contextPolicy).toBe("balanced")
    expect(result.current.compactionThreshold).toBe(80)
    expect(result.current.compactionThresholdExplicit).toBe(false)
    expect(result.current.memoryOverride).toBeNull()
    expect(result.current.summaryOutputOverride).toBeNull()
    expect(result.current.summaryMemoryOverride).toBeNull()
    expect(result.current.isDefaults).toBe(true)
    expect(result.current.buildUpdate().settings).toEqual({
      contextPolicy: "balanced",
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
      memoryOverride: null,
      summaryOutputOverride: null,
      summaryMemoryOverride: null,
    })
  })
})
