import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  hasTranslation,
  translate,
  type Locale,
  type TranslationParams,
} from "@workspace/shared/i18n"

import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { MessageRagConfirmDialog } from "./message-rag-confirm-dialog"

const translated = (
  locale: Locale,
  key: string,
  params?: TranslationParams,
): string => {
  expect(hasTranslation(locale, key)).toBe(true)
  const copy = translate(locale, key, params)
  expect(copy).not.toBe(key)
  return copy
}

const renderDialog = (
  options: {
    open?: boolean
    pendingMessages?: number
    confirming?: boolean
    locale?: Locale
  } = {},
) => {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  render(
    <I18nProvider initialLocale={options.locale ?? "es"}>
      <MessageRagConfirmDialog
        open={options.open ?? true}
        pendingMessages={options.pendingMessages ?? 42}
        confirming={options.confirming ?? false}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </I18nProvider>,
  )
  return { onConfirm, onCancel }
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe("MessageRagConfirmDialog", () => {
  it("renders nothing while closed", () => {
    renderDialog({ open: false })

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("opens an accessible dialog with aria-labelledby, pendingMessages and focus", async () => {
    renderDialog()

    const dialog = await screen.findByRole("dialog")
    expect(dialog).toHaveAttribute("aria-modal", "true")

    const labelledBy = dialog.getAttribute("aria-labelledby")
    expect(labelledBy).toBeTruthy()
    expect(document.getElementById(labelledBy ?? "")?.textContent).toBe(
      translated("es", "providers.messageRagConfirmTitle"),
    )

    const describedBy = dialog.getAttribute("aria-describedby")
    expect(describedBy).toBeTruthy()
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      translated("es", "providers.messageRagConfirmBody", { count: 42 }),
    )
    expect(dialog).toHaveTextContent(/42/)

    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    )
  })

  it("calls onConfirm and onCancel from its footer buttons", async () => {
    const { onConfirm, onCancel } = renderDialog()

    const dialog = await screen.findByRole("dialog")
    fireEvent.click(
      within(dialog).getByRole("button", { name: /confirmar|continuar|aceptar/i }),
    )
    expect(onConfirm).toHaveBeenCalledTimes(1)

    fireEvent.click(
      within(dialog).getByRole("button", { name: /cancelar/i }),
    )
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it("closes with Escape and disables both actions while confirming", async () => {
    const first = renderDialog()
    const dialog = await screen.findByRole("dialog")
    fireEvent.keyDown(document, { key: "Escape" })
    expect(first.onCancel).toHaveBeenCalledTimes(1)
    cleanup()

    renderDialog({ confirming: true })
    const confirmingDialog = await screen.findByRole("dialog")
    for (const button of within(confirmingDialog).getAllByRole("button")) {
      expect(button).toBeDisabled()
    }
  })

  it.each(["es", "en"] as const)(
    "renders the confirmation copy in %s without raw keys",
    async (locale) => {
      const title = translated(locale, "providers.messageRagConfirmTitle")
      const body = translated(locale, "providers.messageRagConfirmBody", {
        count: 7,
      })

      renderDialog({ pendingMessages: 7, locale })

      expect(await screen.findByText(title)).toBeInTheDocument()
      expect(screen.getByText(body)).toBeInTheDocument()
      expect(screen.queryByText(/providers\.messageRag/)).not.toBeInTheDocument()
    },
  )
})
