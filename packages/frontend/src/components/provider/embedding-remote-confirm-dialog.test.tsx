import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { translate } from "@workspace/shared/i18n"
import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"

import { ApiClientError } from "@/lib/api/client"
import { I18nProvider } from "@/lib/hooks/i18n-provider"
import { EmbeddingSettings } from "./embedding-settings"

const mocks = vi.hoisted(() => ({
  getEmbeddingConfig: vi.fn(),
  setEmbeddingConfig: vi.fn(),
  reindexMemoryEmbeddings: vi.fn(),
  reindexMessageRag: vi.fn(),
}))

vi.mock("@/lib/api/embeddings", () => ({
  getEmbeddingConfig: mocks.getEmbeddingConfig,
  setEmbeddingConfig: mocks.setEmbeddingConfig,
  reindexMemoryEmbeddings: mocks.reindexMemoryEmbeddings,
  reindexMessageRag: mocks.reindexMessageRag,
}))

const remoteConfig: EmbeddingConfigDTO = {
  provider: "openai-compatible",
  providerInstanceId: "inst-1",
  models: { openaiCompatible: "text-embedding-3-small" },
  hasApiKey: true,
  enabled: true,
  dimension: 1536,
  status: { indexed: 1, missing: 0 },
  targetLocality: "remote",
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

describe("Embedding remote confirmation dialog", () => {
  beforeEach(() => {
    mocks.getEmbeddingConfig.mockResolvedValue(remoteConfig)
  })

  afterEach(() => {
    cleanup()
    vi.resetAllMocks()
  })

  it("opens an accessible dialog with pendingMemories and resends the PUT with confirmRemoteReindex", async () => {
    const confirmationError = Object.assign(
      new ApiClientError(
        409,
        "REMOTE_REINDEX_CONFIRMATION_REQUIRED",
        "Switching to a remote embedding target requires confirmation.",
      ),
      { details: { pendingMemories: 12 } },
    )
    const updatedConfig: EmbeddingConfigDTO = {
      ...remoteConfig,
      models: { openaiCompatible: "text-embedding-3-large" },
    }
    mocks.setEmbeddingConfig
      .mockRejectedValueOnce(confirmationError)
      .mockResolvedValueOnce(updatedConfig)

    render(
      <I18nProvider initialLocale="es">
        <EmbeddingSettings />
      </I18nProvider>,
    )
    await screen.findByLabelText(/proveedor/i)

    fireEvent.change(screen.getByLabelText(/modelo/i), {
      target: { value: "text-embedding-3-large" },
    })
    fireEvent.click(
      screen.getByRole("button", {
        name: translate("es", "common.save"),
      }),
    )

    await waitFor(() =>
      expect(mocks.setEmbeddingConfig).toHaveBeenCalledTimes(1),
    )
    expect(mocks.setEmbeddingConfig.mock.calls[0]?.[0]).not.toHaveProperty(
      "confirmRemoteReindex",
    )

    const dialog = await screen.findByRole("dialog")
    const labelledBy = dialog.getAttribute("aria-labelledby")
    expect(labelledBy).toBeTruthy()
    expect(document.getElementById(labelledBy ?? "")).not.toBeNull()
    expect(
      document.getElementById(labelledBy ?? "")?.textContent?.trim().length,
    ).toBeGreaterThan(0)

    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    )
    expect(dialog).toHaveTextContent(/12/)

    fireEvent.click(
      within(dialog).getByRole("button", {
        name: /confirmar|continuar|aceptar/i,
      }),
    )

    await waitFor(() =>
      expect(mocks.setEmbeddingConfig).toHaveBeenCalledTimes(2),
    )
    expect(mocks.setEmbeddingConfig.mock.calls[1]?.[0]).toMatchObject({
      confirmRemoteReindex: true,
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-large" },
    })
  })
})
