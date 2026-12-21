import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  hasTranslation,
  translate,
  type Locale,
  type TranslationParams,
} from "@workspace/shared/i18n"
import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"

import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { MessageRagSettings } from "./message-rag-settings"

const idleMessageRagReindex = {
  status: "idle" as const,
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
}

const baseConfig = (
  overrides: Partial<EmbeddingConfigDTO> = {},
): EmbeddingConfigDTO => ({
  provider: "ollama",
  providerInstanceId: null,
  models: { ollama: "nomic-embed-text" },
  hasApiKey: false,
  enabled: true,
  dimension: 8,
  status: { indexed: 2, missing: 1 },
  targetLocality: "local",
  retry: { enabled: true, maxAttempts: 3 },
  remoteReindexLimit: 200,
  reindex: {
    status: "idle",
    target: null,
    startedAt: null,
    finishedAt: null,
    indexed: 0,
    failed: 0,
    missing: null,
    errorCode: null,
  },
  messageRag: {
    enabled: true,
    remoteMessageLimit: 250,
    reindex: idleMessageRagReindex,
    status: { indexedMessages: 4, missingMessages: 2 },
  },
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

const renderSettings = (
  config: EmbeddingConfigDTO = baseConfig(),
  locale: Locale = "es",
) => {
  const onChange = vi.fn()
  render(
    <I18nProvider initialLocale={locale}>
      <MessageRagSettings config={config} onChange={onChange} />
    </I18nProvider>,
  )
  return onChange
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe("MessageRagSettings", () => {
  it("renders the heading, description, toggle and remote limit with shared bounds", () => {
    renderSettings()

    expect(
      screen.getByText(translated("es", "providers.messageRagHeading")),
    ).toBeInTheDocument()
    expect(
      screen.getByText(translated("es", "providers.messageRagDescription")),
    ).toBeInTheDocument()

    const toggle = screen.getByLabelText(
      translated("es", "providers.messageRagToggle"),
    )
    expect(toggle).toBeChecked()

    const limit = screen.getByLabelText(
      translated("es", "providers.messageRagRemoteLimit"),
    )
    expect(limit).toHaveAttribute("min", "1")
    expect(limit).toHaveAttribute("max", "10000")
    expect(limit).toHaveValue(250)
    expect(limit).toHaveClass("tabular-nums")
  })

  it("emits a partial messageRag update when the toggle changes", () => {
    const onChange = renderSettings()

    fireEvent.click(
      screen.getByLabelText(translated("es", "providers.messageRagToggle")),
    )

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({
      messageRag: { enabled: false, remoteMessageLimit: 250 },
    })
  })

  it("emits a partial messageRag update when the remote limit changes", () => {
    const onChange = renderSettings()

    fireEvent.change(
      screen.getByLabelText(
        translated("es", "providers.messageRagRemoteLimit"),
      ),
      { target: { value: "300" } },
    )

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({
      messageRag: { enabled: true, remoteMessageLimit: 300 },
    })
  })

  it("warns that message text leaves the device on a remote target", () => {
    renderSettings(baseConfig({ targetLocality: "remote" }))

    expect(
      screen.getByText(translated("es", "providers.messageRagPrivacyWarning")),
    ).toBeInTheDocument()
  })

  it("does not show the remote privacy warning on a local target", () => {
    renderSettings(baseConfig({ targetLocality: "local" }))

    expect(
      screen.queryByText(
        translated("es", "providers.messageRagPrivacyWarning"),
      ),
    ).not.toBeInTheDocument()
  })

  it.each(["es", "en"] as const)(
    "renders the message RAG copy from the %s dictionary without raw keys",
    (locale) => {
      const keys = [
        "providers.messageRagHeading",
        "providers.messageRagDescription",
        "providers.messageRagToggle",
        "providers.messageRagRemoteLimit",
        "providers.messageRagPrivacyWarning",
      ]
      for (const key of keys) translated(locale, key)

      renderSettings(baseConfig({ targetLocality: "remote" }), locale)

      for (const key of keys) {
        expect(screen.queryByText(key)).not.toBeInTheDocument()
      }
      expect(screen.queryByText(/providers\.messageRag/)).not.toBeInTheDocument()
    },
  )
})
