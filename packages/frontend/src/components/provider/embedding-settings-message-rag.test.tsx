import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  hasTranslation,
  translate,
  type Locale,
  type TranslationParams,
} from "@workspace/shared/i18n"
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

const target = {
  provider: "ollama" as const,
  providerInstanceId: null,
  model: "nomic-embed-text",
}
const started = "2026-12-20T10:00:00.000Z"
const finished = "2026-12-20T10:02:00.000Z"

const idleReindex: EmbeddingConfigDTO["reindex"] = {
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
}

const messageRag = (
  overrides: Partial<EmbeddingConfigDTO["messageRag"]> = {},
): EmbeddingConfigDTO["messageRag"] => ({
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
  ...overrides,
})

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
  reindex: idleReindex,
  messageRag: messageRag(),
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

const renderSettings = () =>
  render(
    <I18nProvider initialLocale="es">
      <EmbeddingSettings />
    </I18nProvider>,
  )

const flushPromises = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const advanceTimers = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  mocks.getEmbeddingConfig.mockResolvedValue(baseConfig())
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe("EmbeddingSettings message RAG composition", () => {
  it("saves the message RAG toggle and remote limit inside messageRag", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(
      baseConfig({ messageRag: messageRag({ enabled: true, remoteMessageLimit: 250 }) }),
    )
    mocks.setEmbeddingConfig.mockImplementation(async (input) =>
      baseConfig({
        messageRag: messageRag({
          enabled: input.messageRag?.enabled ?? true,
          remoteMessageLimit: input.messageRag?.remoteMessageLimit ?? 250,
        }),
      }),
    )
    renderSettings()
    await screen.findByRole("heading", { name: /embeddings/i })

    fireEvent.change(
      screen.getByLabelText(translated("es", "providers.messageRagRemoteLimit")),
      { target: { value: "300" } },
    )
    fireEvent.click(
      screen.getByRole("button", { name: translated("es", "common.save") }),
    )

    await waitFor(() => expect(mocks.setEmbeddingConfig).toHaveBeenCalledTimes(1))
    const input = mocks.setEmbeddingConfig.mock.calls[0]?.[0]
    expect(input).toMatchObject({
      messageRag: { enabled: true, remoteMessageLimit: 300 },
    })
    expect(input.messageRag).not.toHaveProperty("confirmRemoteMessageRag")
  })

  it("confirms the remote message RAG reindex with pendingMessages and confirmRemoteMessageRag", async () => {
    const remote = baseConfig({
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
      hasApiKey: true,
      dimension: 1536,
      targetLocality: "remote",
    })
    mocks.getEmbeddingConfig.mockResolvedValue(remote)
    const confirmationError = new ApiClientError(
      409,
      "REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED",
      "Enabling message RAG against a remote target requires confirmation.",
      { pendingMessages: 17 },
    )
    mocks.setEmbeddingConfig
      .mockRejectedValueOnce(confirmationError)
      .mockResolvedValueOnce(
        baseConfig({
          ...remote,
          messageRag: messageRag({ enabled: true, remoteMessageLimit: 200 }),
        }),
      )
    renderSettings()
    await screen.findByLabelText(/proveedor/i)

    fireEvent.click(
      screen.getByLabelText(translated("es", "providers.messageRagToggle")),
    )
    fireEvent.click(
      screen.getByRole("button", { name: translated("es", "common.save") }),
    )

    await waitFor(() => expect(mocks.setEmbeddingConfig).toHaveBeenCalledTimes(1))
    expect(mocks.setEmbeddingConfig.mock.calls[0]?.[0].messageRag).toEqual({
      enabled: true,
      remoteMessageLimit: 200,
    })

    const dialog = await screen.findByRole("dialog")
    expect(dialog).toHaveTextContent(/17/)
    expect(
      document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")
        ?.textContent,
    ).toBe(translated("es", "providers.messageRagConfirmTitle"))

    fireEvent.click(
      within(dialog).getByRole("button", { name: /confirmar|continuar|aceptar/i }),
    )

    await waitFor(() => expect(mocks.setEmbeddingConfig).toHaveBeenCalledTimes(2))
    expect(mocks.setEmbeddingConfig.mock.calls[1]?.[0].messageRag).toMatchObject({
      enabled: true,
      remoteMessageLimit: 200,
      confirmRemoteMessageRag: true,
    })
  })

  it("shows message RAG limitReached and runs the message RAG reindex", async () => {
    const limited = baseConfig({
      messageRag: messageRag({
        enabled: true,
        status: { indexedMessages: 40, missingMessages: 10 },
        reindex: {
          status: "completed",
          target,
          startedAt: started,
          finishedAt: finished,
          indexed: 40,
          failed: 0,
          missing: 10,
          errorCode: null,
          limitReached: true,
        },
      }),
    })
    mocks.getEmbeddingConfig
      .mockResolvedValueOnce(limited)
      .mockResolvedValueOnce(
        baseConfig({ messageRag: messageRag({ enabled: true, status: { indexedMessages: 50, missingMessages: 0 } }) }),
      )
    mocks.reindexMessageRag.mockResolvedValue({ indexed: 40, missing: 0, failed: 0 })
    renderSettings()
    await screen.findByRole("heading", { name: /embeddings/i })

    expect(
      screen.getByText(translated("es", "providers.messageRagLimitReached")),
    ).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", { name: translated("es", "providers.messageRagReindex") }),
    )
    await waitFor(() => expect(mocks.reindexMessageRag).toHaveBeenCalledWith())
    expect(mocks.getEmbeddingConfig.mock.calls.length).toBeGreaterThan(1)
  })

  it("disables the message RAG reindex button with a spinner while running", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(
      baseConfig({
        messageRag: messageRag({
          enabled: true,
          reindex: {
            status: "running",
            target,
            startedAt: started,
            finishedAt: null,
            indexed: 3,
            failed: 0,
            missing: null,
            errorCode: null,
          },
        }),
      }),
    )
    renderSettings()
    await screen.findByRole("heading", { name: /embeddings/i })

    expect(
      screen.getAllByText(translated("es", "providers.messageRagReindexRunning")).length,
    ).toBeGreaterThan(0)
    const spinning = screen
      .getAllByRole("button")
      .filter((button) => button.querySelector('[data-slot="spinner"]') !== null)
    expect(spinning.some((button) => (button as HTMLButtonElement).disabled)).toBe(true)
  })

  it("keeps polling while the message RAG reindex is pending or running", async () => {
    vi.useFakeTimers()
    mocks.getEmbeddingConfig
      .mockResolvedValueOnce(
        baseConfig({
          messageRag: messageRag({
            reindex: {
              status: "pending",
              target,
              startedAt: started,
              finishedAt: null,
              indexed: 0,
              failed: 0,
              missing: null,
              errorCode: null,
            },
          }),
        }),
      )
      .mockResolvedValueOnce(
        baseConfig({
          messageRag: messageRag({
            reindex: {
              status: "running",
              target,
              startedAt: started,
              finishedAt: null,
              indexed: 5,
              failed: 0,
              missing: null,
              errorCode: null,
            },
          }),
        }),
      )
      .mockResolvedValue(
        baseConfig({
          messageRag: messageRag({
            reindex: {
              status: "completed",
              target,
              startedAt: started,
              finishedAt: finished,
              indexed: 5,
              failed: 0,
              missing: 0,
              errorCode: null,
            },
          }),
        }),
      )
    renderSettings()
    await flushPromises()
    const initialCalls = mocks.getEmbeddingConfig.mock.calls.length
    expect(initialCalls).toBeGreaterThanOrEqual(1)

    await advanceTimers(3000)
    const afterFirstPoll = mocks.getEmbeddingConfig.mock.calls.length
    expect(afterFirstPoll).toBeGreaterThan(initialCalls)

    await advanceTimers(3000)
    const afterSecondPoll = mocks.getEmbeddingConfig.mock.calls.length
    expect(afterSecondPoll).toBeGreaterThanOrEqual(afterFirstPoll + 1)

    await advanceTimers(30_000)
    expect(mocks.getEmbeddingConfig).toHaveBeenCalledTimes(afterSecondPoll)
  })
})
