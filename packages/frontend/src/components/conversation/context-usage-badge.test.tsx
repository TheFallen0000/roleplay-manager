import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import type * as React from "react"

import type { PromptContextMetadataDTO } from "@workspace/shared/types/context"

import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { ContextUsageBadge } from "./context-usage-badge"

const metadata = (
  overrides: Partial<PromptContextMetadataDTO> = {},
): PromptContextMetadataDTO => ({
  characterName: "Test",
  characterVersion: 1,
  summaryId: null,
  memoryCount: 0,
  recentMessageCount: 10,
  totalContextMessages: 10,
  totalCharacters: 0,
  systemTokens: 500,
  messageTokens: 500,
  inputTokens: 1_000,
  outputReserve: 200,
  totalTokens: 1_200,
  contextWindow: 10_000,
  contextPercent: 12,
  compactionThreshold: 80,
  ...overrides,
})

const renderBadge = (
  props: Partial<React.ComponentProps<typeof ContextUsageBadge>> = {},
) =>
  render(
    <I18nProvider initialLocale="en">
      <ContextUsageBadge metadata={metadata()} draftTokens={0} {...props} />
    </I18nProvider>,
  )

describe("ContextUsageBadge", () => {
  it("shows the live percentage including the draft", () => {
    renderBadge({ draftTokens: 300 })

    expect(screen.getByText("15%")).toBeTruthy()
    expect(
      screen.getByLabelText(
        "Estimated context: 1.5k of 10k tokens (15%)",
      ),
    ).toBeTruthy()
  })

  it("shows the estimated tokens when the window is unknown", () => {
    renderBadge({
      metadata: metadata({ contextWindow: null, contextPercent: null }),
      draftTokens: 300,
    })

    expect(screen.getByText("~1.5k")).toBeTruthy()
    expect(
      screen.getByLabelText(
        "Estimated context: 1.5k tokens. Context window unknown.",
      ),
    ).toBeTruthy()
  })

  it("marks a nearly full context", () => {
    renderBadge({
      metadata: metadata({ contextWindow: 1_400, contextPercent: 86 }),
    })

    expect(screen.getByText("86%")).toBeTruthy()
    expect(screen.getByText("86%").className).toContain("amber")
  })

  it("uses the conversation threshold for the warning", () => {
    renderBadge({
      metadata: metadata({
        contextWindow: 2_000,
        contextPercent: 60,
        compactionThreshold: 50,
      }),
    })

    expect(screen.getByText("60%").className).toContain("amber")
  })

  it("S139-UI-2: keeps the estimated aria-label with a calibrated tokenizer", () => {
    renderBadge({
      metadata: metadata({
        tokenizer: {
          family: null,
          source: "calibrated",
          model: "llama3",
          calibrationFactor: 1.6,
        },
      } as never),
      draftTokens: 60,
    })

    expect(screen.getByLabelText(/^Estimated context/)).toBeTruthy()
    expect(
      screen.queryByText(/exact value depends on the model tokenizer/i),
    ).toBeNull()
  })
})
