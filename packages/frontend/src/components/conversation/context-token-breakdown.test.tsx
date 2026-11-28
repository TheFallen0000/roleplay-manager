import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { ContextTokenBreakdown } from "./context-token-breakdown"

const metadata = (overrides: Record<string, unknown> = {}) =>
  ({
    characterName: "Test",
    characterVersion: 1,
    summaryId: null,
    memoryCount: 0,
    recentMessageCount: 10,
    totalContextMessages: 10,
    totalCharacters: 0,
    systemTokens: 100,
    messageTokens: 200,
    toolTokens: 50,
    inputTokens: 350,
    outputReserve: 100,
    totalTokens: 450,
    contextWindow: 1_000,
    contextPercent: 45,
    compactionThreshold: 80,
    tokenizer: {
      family: "o200k_base",
      source: "exact",
      model: "gpt-4o",
      calibrationFactor: null,
    },
    ...overrides,
  }) as never

const renderBreakdown = (
  value: ReturnType<typeof metadata>,
  locale: "es" | "en" = "es",
) =>
  render(
    <I18nProvider initialLocale={locale}>
      <ContextTokenBreakdown metadata={value} />
    </I18nProvider>,
  )

const valueOf = (label: string): string => {
  const labelNode = screen.getByText(label)
  return labelNode.parentElement?.textContent ?? ""
}

describe("ContextTokenBreakdown S139", () => {
  it("S139-UI-1: renders the tools row and the rows add up to inputTokens", () => {
    renderBreakdown(metadata())

    expect(screen.getByText("Herramientas y formato")).toBeTruthy()
    expect(valueOf("Herramientas y formato")).toContain("50")

    const system = Number(valueOf("Sistema").match(/\d+/)?.[0])
    const messages = Number(valueOf("Mensajes").match(/\d+/)?.[0])
    const tools = Number(valueOf("Herramientas y formato").match(/\d+/)?.[0])
    expect(system + messages + tools).toBe(350)
  })

  it("S139-UI-1: shows the source label in Spanish", () => {
    renderBreakdown(metadata())

    expect(screen.getByText(/exacto/i)).toBeTruthy()
  })

  it("S139-UI-1: shows the calibrated and estimated source labels in English", () => {
    renderBreakdown(
      metadata({
        tokenizer: {
          family: null,
          source: "calibrated",
          model: "llama3",
          calibrationFactor: 1.6,
        },
      }),
      "en",
    )
    expect(screen.getByText(/calibrated/i)).toBeTruthy()

    render(
      <I18nProvider initialLocale="en">
        <ContextTokenBreakdown
          metadata={metadata({
            tokenizer: {
              family: null,
              source: "heuristic",
              model: "llama3",
              calibrationFactor: null,
            },
          })}
        />
      </I18nProvider>,
    )
    expect(screen.getAllByText(/estimated/i).length).toBeGreaterThan(0)
  })

  it("S139-UI-1: uses tabular numbers for the source line", () => {
    renderBreakdown(metadata())

    const source = screen.getByText(/exacto/i)
    expect(source.closest(".tabular-nums")).not.toBeNull()
  })
})
