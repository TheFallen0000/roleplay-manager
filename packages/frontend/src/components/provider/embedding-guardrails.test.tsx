import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  EMBEDDING_REINDEX_REMOTE_LIMIT,
  EMBEDDING_RETRY,
} from "@workspace/shared/lib/embedding-guardrails"
import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"

import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { EmbeddingGuardrails } from "./embedding-guardrails"

const config: EmbeddingConfigDTO = {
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
    limitReached: false,
  },
  messageRag: {
    enabled: false,
    remoteMessageLimit: 200,
    status: { indexedMessages: 0, missingMessages: 0 },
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
  },
}

const renderGuardrails = (current: EmbeddingConfigDTO = config) => {
  const onChange = vi.fn()
  render(
    <I18nProvider initialLocale="es">
      <EmbeddingGuardrails config={current} onChange={onChange} />
    </I18nProvider>,
  )
  return onChange
}

const expectPartialUpdate = (update: Record<string, unknown>) => {
  expect(update).not.toHaveProperty("provider")
  expect(update).not.toHaveProperty("providerInstanceId")
  expect(update).not.toHaveProperty("models")
  expect(update).not.toHaveProperty("confirmRemoteReindex")
}

describe("EmbeddingGuardrails", () => {
  afterEach(() => {
    cleanup()
    vi.resetAllMocks()
  })

  it("renders accessible retry and remote limit controls with shared bounds", () => {
    renderGuardrails()

    const retryToggle = screen.getByLabelText(/reintent/i)
    expect(retryToggle).toBeInTheDocument()
    expect(retryToggle).toBeChecked()

    const maxAttempts = screen.getByLabelText(/m[aá]ximos/i)
    expect(maxAttempts).toHaveAttribute(
      "min",
      String(EMBEDDING_RETRY.minMaxAttempts),
    )
    expect(maxAttempts).toHaveAttribute(
      "max",
      String(EMBEDDING_RETRY.maxMaxAttempts),
    )
    expect(maxAttempts).toHaveValue(3)

    const remoteLimit = screen.getByLabelText(/l[ií]mite/i)
    expect(remoteLimit).toHaveAttribute(
      "min",
      String(EMBEDDING_REINDEX_REMOTE_LIMIT.min),
    )
    expect(remoteLimit).toHaveAttribute(
      "max",
      String(EMBEDDING_REINDEX_REMOTE_LIMIT.max),
    )
    expect(remoteLimit).toHaveValue(200)
  })

  it("emits a partial update when the retry toggle changes", () => {
    const onChange = renderGuardrails()

    fireEvent.click(screen.getByLabelText(/reintent/i))

    expect(onChange).toHaveBeenCalledTimes(1)
    const update = onChange.mock.calls[0]?.[0] as Record<string, unknown>
    expect(update).toEqual({
      retry: { enabled: false, maxAttempts: 3 },
      remoteReindexLimit: 200,
    })
    expectPartialUpdate(update)
  })

  it("emits a partial update with the new max attempts", () => {
    const onChange = renderGuardrails()

    fireEvent.change(screen.getByLabelText(/m[aá]ximos/i), {
      target: { value: "4" },
    })

    expect(onChange).toHaveBeenCalledTimes(1)
    const update = onChange.mock.calls[0]?.[0] as Record<string, unknown>
    expect(update).toEqual({
      retry: { enabled: true, maxAttempts: 4 },
      remoteReindexLimit: 200,
    })
    expectPartialUpdate(update)
  })

  it("emits a partial update with the new remote reindex limit", () => {
    const onChange = renderGuardrails()

    fireEvent.change(screen.getByLabelText(/l[ií]mite/i), {
      target: { value: "500" },
    })

    expect(onChange).toHaveBeenCalledTimes(1)
    const update = onChange.mock.calls[0]?.[0] as Record<string, unknown>
    expect(update).toEqual({
      retry: { enabled: true, maxAttempts: 3 },
      remoteReindexLimit: 500,
    })
    expectPartialUpdate(update)
  })
})
