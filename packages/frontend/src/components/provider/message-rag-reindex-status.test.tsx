import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import {
  hasTranslation,
  translate,
  type Locale,
  type TranslationParams,
} from "@workspace/shared/i18n"
import type { MessageRagReindexStateDTO } from "@workspace/shared/types/embedding"

import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { MessageRagReindexStatus } from "./message-rag-reindex-status"

const target = {
  provider: "ollama" as const,
  providerInstanceId: null,
  model: "nomic-embed-text",
}
const started = "2026-12-20T10:00:00.000Z"
const finished = "2026-12-20T10:02:00.000Z"

const baseReindex = (
  overrides: Partial<MessageRagReindexStateDTO> = {},
): MessageRagReindexStateDTO => ({
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
  ...overrides,
})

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

const renderStatus = (
  reindex: MessageRagReindexStateDTO,
  locale: Locale = "es",
) =>
  render(
    <I18nProvider initialLocale={locale}>
      <MessageRagReindexStatus reindex={reindex} />
    </I18nProvider>,
  )

afterEach(cleanup)

describe("MessageRagReindexStatus", () => {
  it("announces the running state politely and renders tabular counters", () => {
    const { container } = renderStatus(
      baseReindex({
        status: "running",
        target,
        startedAt: started,
        indexed: 61,
        failed: 37,
        missing: null,
      }),
    )

    const label = translated("es", "providers.messageRagReindexRunning")
    expect(screen.getByText(label)).toBeInTheDocument()

    const live = container.querySelector('[aria-live="polite"]')
    expect(live).not.toBeNull()
    expect(live?.textContent).toContain(label)
    expect(container.querySelector(".tabular-nums")).not.toBeNull()

    expect(screen.getAllByText(/\b61\b/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/\b37\b/).length).toBeGreaterThan(0)
  })

  it("renders the completed state from the dictionary", () => {
    renderStatus(
      baseReindex({
        status: "completed",
        target,
        startedAt: started,
        finishedAt: finished,
        indexed: 61,
        failed: 37,
        missing: 23,
      }),
    )

    expect(
      screen.getByText(translated("es", "providers.messageRagReindexDone")),
    ).toBeInTheDocument()
    expect(screen.getAllByText(/\b23\b/).length).toBeGreaterThan(0)
  })

  it("shows the limit reached notice only when the run hit the remote limit", () => {
    const { unmount } = renderStatus(
      baseReindex({
        status: "completed",
        target,
        startedAt: started,
        finishedAt: finished,
        indexed: 200,
        failed: 0,
        missing: 150,
        limitReached: true,
      }),
    )

    const notice = translated("es", "providers.messageRagLimitReached")
    expect(screen.getByText(notice)).toBeInTheDocument()
    unmount()

    renderStatus(
      baseReindex({
        status: "completed",
        target,
        startedAt: started,
        finishedAt: finished,
        indexed: 200,
        failed: 0,
        missing: 0,
      }),
    )
    expect(screen.queryByText(notice)).not.toBeInTheDocument()
  })

  it.each(["es", "en"] as const)(
    "renders the message RAG reindex copy in %s without raw keys",
    (locale) => {
      const keys = [
        "providers.messageRagReindexRunning",
        "providers.messageRagReindexDone",
        "providers.messageRagLimitReached",
      ]
      for (const key of keys) translated(locale, key)

      renderStatus(
        baseReindex({
          status: "completed",
          target,
          startedAt: started,
          finishedAt: finished,
          indexed: 4,
          failed: 0,
          missing: 1,
          limitReached: true,
        }),
        locale,
      )

      expect(
        screen.getByText(translated(locale, "providers.messageRagReindexDone")),
      ).toBeInTheDocument()
      expect(
        screen.getByText(translated(locale, "providers.messageRagLimitReached")),
      ).toBeInTheDocument()
      for (const key of keys) {
        expect(screen.queryByText(key)).not.toBeInTheDocument()
      }
      expect(screen.queryByText(/providers\.messageRag/)).not.toBeInTheDocument()
    },
  )
})
