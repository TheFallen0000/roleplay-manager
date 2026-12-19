import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { ContextOverridesCard } from "./context-overrides-card"

type Section = "memory" | "summaryOutput" | "summaryMemory"

type Overrides = Record<Section, number | null>

type Resolution = {
  requested: number
  applied: number
  clipped: boolean
}

const emptyOverrides: Overrides = {
  memory: null,
  summaryOutput: null,
  summaryMemory: null,
}

function StatefulCard({
  initial,
  budgets,
  resolutions,
  contextWindow,
  onChange,
  locale = "es",
}: {
  initial: Overrides
  budgets: Record<Section, number>
  resolutions?: Partial<Record<Section, Resolution>>
  contextWindow: number | null
  onChange: (section: Section, value: number | null) => void
  locale?: "es" | "en"
}) {
  const [overrides, setOverrides] = useState<Overrides>(initial)
  return (
    <I18nProvider initialLocale={locale}>
      <ContextOverridesCard
        overrides={overrides}
        budgets={budgets}
        resolutions={resolutions}
        contextWindow={contextWindow}
        onChange={(section, value) => {
          onChange(section, value)
          setOverrides((current) => ({ ...current, [section]: value }))
        }}
      />
    </I18nProvider>
  )
}

const renderCard = (
  options: {
    initial?: Partial<Overrides>
    budgets?: Record<Section, number>
    resolutions?: Partial<Record<Section, Resolution>>
    contextWindow?: number | null
    locale?: "es" | "en"
  } = {},
) => {
  const onChange = vi.fn()
  render(
    <StatefulCard
      initial={{ ...emptyOverrides, ...options.initial }}
      budgets={
        options.budgets ?? {
          memory: 960,
          summaryOutput: 800,
          summaryMemory: 960,
        }
      }
      resolutions={options.resolutions}
      contextWindow={
        options.contextWindow === undefined ? 8_000 : options.contextWindow
      }
      onChange={onChange}
      locale={options.locale}
    />,
  )
  return { onChange }
}

afterEach(cleanup)

describe("ContextOverridesCard", () => {
  it("renders policy budgets from props and disables policy-mode inputs", () => {
    const { onChange } = renderCard({
      initial: { memory: null, summaryOutput: 600, summaryMemory: null },
      budgets: { memory: 1234, summaryOutput: 800, summaryMemory: 890 },
    })

    const memory = screen.getByLabelText("Memoria (tokens)")
    const summaryOutput = screen.getByLabelText("Salida del resumen (tokens)")
    const summaryMemory = screen.getByLabelText(
      "Memoria del resumen (tokens)",
    )

    expect(memory).toHaveValue(1234)
    expect(memory).toBeDisabled()
    expect(summaryOutput).toHaveValue(600)
    expect(summaryOutput).toBeEnabled()
    expect(summaryMemory).toHaveValue(890)
    expect(summaryMemory).toBeDisabled()

    expect(
      screen.getByRole("switch", { name: "Usar política para memoria" }),
    ).toBeChecked()
    expect(
      screen.getByRole("switch", {
        name: "Usar política para salida del resumen",
      }),
    ).not.toBeChecked()

    expect(onChange).not.toHaveBeenCalled()
  })

  it("switches a section to manual using the effective policy value", async () => {
    const { onChange } = renderCard({
      budgets: { memory: 1234, summaryOutput: 800, summaryMemory: 890 },
    })

    await userEvent.click(
      screen.getByRole("switch", { name: "Usar política para memoria" }),
    )

    expect(onChange).toHaveBeenCalledWith("memory", 1234)
    expect(screen.getByLabelText("Memoria (tokens)")).toHaveValue(1234)
    expect(screen.getByLabelText("Memoria (tokens)")).toBeEnabled()
  })

  it("resets each field independently to the policy mode", async () => {
    const { onChange } = renderCard({
      initial: { memory: 500, summaryOutput: 600, summaryMemory: 700 },
    })

    await userEvent.click(
      screen.getByRole("button", { name: "Restablecer memoria" }),
    )
    expect(onChange).toHaveBeenLastCalledWith("memory", null)

    await userEvent.click(
      screen.getByRole("button", { name: "Restablecer salida del resumen" }),
    )
    expect(onChange).toHaveBeenLastCalledWith("summaryOutput", null)

    await userEvent.click(
      screen.getByRole("button", { name: "Restablecer memoria del resumen" }),
    )
    expect(onChange).toHaveBeenLastCalledWith("summaryMemory", null)
  })

  it("shows an associated range error with aria-describedby for out-of-range input", async () => {
    renderCard({ initial: { memory: 500 } })

    const memory = screen.getByLabelText("Memoria (tokens)")
    await userEvent.clear(memory)
    await userEvent.type(memory, "9000")

    expect(memory).toHaveAttribute("aria-invalid", "true")
    const describedBy = memory.getAttribute("aria-describedby")
    expect(describedBy).toBeTruthy()
    const error = document.getElementById(describedBy!)
    expect(error).not.toBeNull()
    expect(error?.textContent).toMatch(/0/)
    expect(error?.textContent).toMatch(/8192/)
  })

  it("warns with aria-live when a resolution is clipped and renders applied values from props", () => {
    renderCard({
      initial: { summaryOutput: 3000 },
      resolutions: {
        summaryOutput: { requested: 3000, applied: 500, clipped: true },
      },
      contextWindow: 4_000,
    })

    expect(
      screen.getByLabelText("Salida del resumen (tokens)"),
    ).toHaveValue(3000)
    const status = screen.getByRole("status")
    expect(status).toHaveAttribute("aria-live", "polite")
    expect(status.textContent).toMatch(/500/)
    expect(status.textContent).toMatch(/recort/i)
  })

  it("warns with aria-live when the window is unknown and an override is fixed", () => {
    renderCard({
      initial: { memory: 700 },
      contextWindow: null,
    })

    const status = screen.getByRole("status")
    expect(status).toHaveAttribute("aria-live", "polite")
    expect(status.textContent).toMatch(/ventana/i)
  })

  it("renders the labels in English", () => {
    renderCard({ locale: "en" })

    expect(screen.getByLabelText("Memory (tokens)")).toBeInTheDocument()
    expect(
      screen.getByLabelText("Summary output (tokens)"),
    ).toBeInTheDocument()
    expect(
      screen.getByLabelText("Summary memory (tokens)"),
    ).toBeInTheDocument()
  })
})
