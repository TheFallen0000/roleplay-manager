import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { hasTranslation, translate, type Locale, type TranslationParams } from "@workspace/shared/i18n"
import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"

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

const idleReindex: ReindexFixture = {
  status: "idle",
  target: null,
  startedAt: null,
  finishedAt: null,
  indexed: 0,
  failed: 0,
  missing: null,
  errorCode: null,
}

const idleMessageRag = (): EmbeddingConfigDTO["messageRag"] => ({
  enabled: false, remoteMessageLimit: 200, status: { indexedMessages: 0, missingMessages: 0 },
  reindex: { status: "idle", target: null, startedAt: null, finishedAt: null, indexed: 0, failed: 0, missing: null, errorCode: null },
})

const ollamaConfig: EmbeddingConfigDTO = {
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
  messageRag: idleMessageRag(),
}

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
  reindex: idleReindex,
  messageRag: idleMessageRag(),
}

type ReindexStatus = "idle" | "pending" | "running" | "completed" | "failed"

interface ReindexTarget {
  provider: "ollama" | "openai-compatible"
  providerInstanceId: string | null
  model: string
}

interface ReindexFixture {
  status: ReindexStatus
  target: ReindexTarget | null
  startedAt: string | null
  finishedAt: string | null
  indexed: number
  failed: number
  missing: number | null
  errorCode: "interrupted" | "provider-unavailable" | "unknown" | null
  limitReached?: boolean
}

// The fixture mirrors the required reindex field with a local shape; the
// intersection keeps the test explicit without weakening the shared DTO.
type EmbeddingConfigWithReindex = EmbeddingConfigDTO & { reindex: ReindexFixture }

const target: ReindexTarget = {
  provider: "ollama",
  providerInstanceId: null,
  model: "nomic-embed-text",
}
const started = "2026-12-06T10:00:00.000Z"
const finished = "2026-12-06T10:02:00.000Z"

const config = (
  overrides: Partial<ReindexFixture> = {},
): EmbeddingConfigWithReindex => ({
  ...ollamaConfig,
  reindex: { ...idleReindex, ...overrides } as ReindexFixture,
})

const pendingConfig = (overrides: Partial<ReindexFixture> = {}) =>
  config({ status: "pending", target, startedAt: started, ...overrides })

const runningConfig = (overrides: Partial<ReindexFixture> = {}) =>
  config({ status: "running", target, startedAt: started, ...overrides })

const completedConfig = (overrides: Partial<ReindexFixture> = {}) =>
  config({ status: "completed", target, startedAt: started, finishedAt: finished, ...overrides })

const failedConfig = (overrides: Partial<ReindexFixture> = {}) =>
  config({ status: "failed", target, startedAt: started, finishedAt: finished, errorCode: "unknown", ...overrides })

const renderSettings = (locale: Locale = "es") =>
  render(
    <I18nProvider initialLocale={locale}>
      <EmbeddingSettings />
    </I18nProvider>,
  )

/**
 * Resolves a dictionary key and asserts it exists and is not returned verbatim,
 * so a test can never pass by rendering the raw key.
 */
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

const buttonFor = (label: string): HTMLElement => {
  const element = screen.getByText(label)
  return element.closest("button") ?? element
}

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
  mocks.getEmbeddingConfig.mockResolvedValue(ollamaConfig)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe("EmbeddingSettings", () => {
  it("loads the config and shows the provider, model and index status", async () => {
    renderSettings()
    expect(
      await screen.findByRole("heading", { name: /embeddings/i }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/proveedor/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/modelo/i)).toBeInTheDocument()
    expect(screen.getByText(/2.*indexad/i)).toBeInTheDocument()
    expect(screen.getByText(/1.*pendiente/i)).toBeInTheDocument()
    expect(mocks.getEmbeddingConfig).toHaveBeenCalledWith()
  })

  it("warns that memory text leaves the device when a remote provider is selected", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(remoteConfig)
    renderSettings()
    expect(
      await screen.findByText(/sale del dispositivo/i),
    ).toBeInTheDocument()
  })

  it("bases the privacy warning on targetLocality rather than the provider id", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue({ ...ollamaConfig, targetLocality: "remote" })
    const first = renderSettings()
    await screen.findByLabelText(/proveedor/i)
    expect(screen.getByText(/sale del dispositivo/i)).toBeInTheDocument()
    first.unmount()
    mocks.getEmbeddingConfig.mockResolvedValue({ ...remoteConfig, targetLocality: "local" })
    renderSettings()
    await screen.findByLabelText(/proveedor/i)
    expect(screen.queryByText(/sale del dispositivo/i)).not.toBeInTheDocument()
  })

  it("shows the limit reached notice when the reindex stopped at the remote limit", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(completedConfig({ indexed: 200, failed: 0, missing: 300, limitReached: true }))
    renderSettings()
    await screen.findByLabelText(/proveedor/i)
    const notice = screen.getByText(/l[ií]mite alcanzado/i)
    expect(notice).toBeInTheDocument()
    expect(notice.textContent?.toLowerCase()).toContain("reindexar")
  })

  it("reindexes and refreshes the index status", async () => {
    mocks.reindexMemoryEmbeddings.mockResolvedValue({
      indexed: 3,
      missing: 0,
      failed: 0,
    })
    mocks.getEmbeddingConfig
      .mockResolvedValueOnce(ollamaConfig)
      .mockResolvedValueOnce({
        ...ollamaConfig,
        status: { indexed: 3, missing: 0 },
      })
    renderSettings()
    await screen.findByRole("heading", { name: /embeddings/i })
    await userEvent.click(
      screen.getByRole("button", { name: /reindexar/i }),
    )
    await waitFor(() =>
      expect(mocks.reindexMemoryEmbeddings).toHaveBeenCalledWith(),
    )
    expect(await screen.findByText(/3.*indexad/i)).toBeInTheDocument()
    expect(screen.getByText(/0.*pendiente/i)).toBeInTheDocument()
  })

  it("uses the translation dictionary instead of hardcoded copy", async () => {
    renderSettings()
    await screen.findByRole("heading", { name: /embeddings/i })

    // The Spanish dictionary owns the copy; the component must not print the
    // raw key. This guards against a hardcoded label sneaking in.
    expect(screen.queryByText("providers.embeddingHeading")).not.toBeInTheDocument()
  })
})

describe("EmbeddingSettings reindex state", () => {
  it.each([
    ["pending", "providers.embeddingReindexPending"],
    ["running", "providers.embeddingReindexRunning"],
    ["completed", "providers.embeddingReindexCompleted"],
    ["failed", "providers.embeddingReindexFailed"],
  ] as const)("renders the %s reindex state", async (status, key) => {
    mocks.getEmbeddingConfig.mockResolvedValue(
      config({
        status,
        target,
        startedAt: started,
        finishedAt:
          status === "completed" || status === "failed" ? finished : null,
      }),
    )
    renderSettings()
    expect(await screen.findByText(translated("es", key))).toBeInTheDocument()
  })

  it("shows the reindex counters independently of the persisted index status", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue({
      ...completedConfig({ indexed: 61, failed: 37, missing: 23 }),
      status: { indexed: 1, missing: 99 },
    })
    renderSettings()
    await screen.findByText(
      translated("es", "providers.embeddingReindexCompleted"),
    )
    expect(screen.getByText(/\b61\b/)).toBeInTheDocument()
    expect(screen.getByText(/\b37\b/)).toBeInTheDocument()
    expect(screen.getByText(/\b23\b/)).toBeInTheDocument()
  })

  it("shows the translated failure warning and re-enables the manual button", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(
      failedConfig({ indexed: 4, failed: 2, missing: 8 }),
    )
    renderSettings()
    expect(
      await screen.findByText(
        translated("es", "providers.embeddingReindexFailed"),
      ),
    ).toBeInTheDocument()
    expect(
      buttonFor(translated("es", "providers.embeddingReindex")),
    ).toBeEnabled()
  })

  it("disables the manual button and shows a spinner while the run is active", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(
      runningConfig({ indexed: 12, missing: null }),
    )
    renderSettings()

    const label = translated("es", "providers.embeddingReindexRunning")
    await screen.findByText(label)

    const manualButton = buttonFor(label)
    expect(manualButton).toBeDisabled()
    expect(
      manualButton.querySelector('[data-slot="spinner"]'),
    ).not.toBeNull()
  })

  it.each(["es", "en"] as const)(
    "renders the reindex copy from the %s dictionary without raw keys",
    async (locale) => {
      mocks.getEmbeddingConfig.mockResolvedValue(completedConfig())

      renderSettings(locale)

      const keys = [
        "providers.embeddingReindexPending",
        "providers.embeddingReindexRunning",
        "providers.embeddingReindexCompleted",
        "providers.embeddingReindexFailed",
      ]

      for (const key of keys) {
        translated(locale, key)
        expect(screen.queryByText(key)).not.toBeInTheDocument()
      }

      expect(
        await screen.findByText(
          translated(locale, "providers.embeddingReindexCompleted"),
        ),
      ).toBeInTheDocument()
    },
  )

  it.each(["es", "en"] as const)(
    "smoke renders the limit reached notice in %s",
    async (locale) => {
      mocks.getEmbeddingConfig.mockResolvedValue(
        completedConfig({ missing: 4, limitReached: true }),
      )
      renderSettings(locale)
      await screen.findByLabelText(locale === "es" ? /proveedor/i : /provider/i)
      if (locale === "es") {
        expect(screen.getByText(/l[ií]mite alcanzado/i)).toBeInTheDocument()
      }
      expect(screen.queryByText(/providers\.embedding/)).not.toBeInTheDocument()
    },
  )
})

describe("EmbeddingSettings reindex polling", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it("polls while pending/running and stops once the run completes", async () => {
    mocks.getEmbeddingConfig
      .mockResolvedValueOnce(pendingConfig())
      .mockResolvedValueOnce(runningConfig({ indexed: 16, missing: null }))
      .mockResolvedValue(
        completedConfig({ indexed: 16, failed: 0, missing: 0 }),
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

    // The second poll returned `completed`; polling must stop there.
    await advanceTimers(30_000)
    expect(mocks.getEmbeddingConfig).toHaveBeenCalledTimes(afterSecondPoll)
  })

  it.each(["completed", "failed", "idle"] as const)(
    "stops polling when the persisted run reaches %s",
    async (status) => {
      mocks.getEmbeddingConfig
        .mockResolvedValueOnce(pendingConfig())
        .mockResolvedValue(
          config({
            status,
            target: status === "idle" ? null : target,
            startedAt: status === "idle" ? null : started,
            finishedAt:
              status === "completed" || status === "failed" ? finished : null,
          }),
        )

      renderSettings()
      await flushPromises()
      await advanceTimers(3000)
      const afterTerminalState = mocks.getEmbeddingConfig.mock.calls.length
      expect(afterTerminalState).toBeGreaterThanOrEqual(2)

      await advanceTimers(30_000)
      expect(mocks.getEmbeddingConfig).toHaveBeenCalledTimes(
        afterTerminalState,
      )
    },
  )

  it("caps polling and lets the manual reindex restart it", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(pendingConfig())
    mocks.reindexMemoryEmbeddings.mockResolvedValue({
      indexed: 3,
      missing: 0,
      failed: 0,
    })
    renderSettings()
    await flushPromises()

    // Keep the run `pending`: a bounded poller must stop on its own.
    await advanceTimers(4 * 60 * 1000)
    const beforeCap = mocks.getEmbeddingConfig.mock.calls.length
    expect(beforeCap).toBeGreaterThan(1)
    await advanceTimers(2 * 60 * 1000)
    const afterCap = mocks.getEmbeddingConfig.mock.calls.length
    expect(afterCap).toBe(beforeCap)

    const manualButton = buttonFor(
      translated("es", "providers.embeddingReindex"),
    )
    expect(manualButton).toBeEnabled()

    fireEvent.click(manualButton)
    await flushPromises()
    expect(mocks.reindexMemoryEmbeddings).toHaveBeenCalledTimes(1)

    const afterManualClick = mocks.getEmbeddingConfig.mock.calls.length
    await advanceTimers(3000)
    expect(mocks.getEmbeddingConfig.mock.calls.length).toBeGreaterThan(
      afterManualClick,
    )
  })

  it("starts polling when saving a config returns a pending reindex", async () => {
    mocks.getEmbeddingConfig
      .mockResolvedValueOnce(config({ status: "idle" }))
      .mockResolvedValue(pendingConfig())
    mocks.setEmbeddingConfig.mockResolvedValue(pendingConfig())
    renderSettings()
    await flushPromises()

    fireEvent.change(screen.getByLabelText(/modelo/i), {
      target: { value: "mxbai-embed-large" },
    })
    fireEvent.click(
      screen.getByRole("button", {
        name: translated("es", "common.save"),
      }),
    )
    await flushPromises()
    expect(mocks.setEmbeddingConfig).toHaveBeenCalledTimes(1)
    const afterSave = mocks.getEmbeddingConfig.mock.calls.length
    await advanceTimers(3000)
    expect(mocks.getEmbeddingConfig.mock.calls.length).toBeGreaterThan(
      afterSave,
    )
  })

  it("stops polling and leaves no timers after unmount", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(pendingConfig())
    const { unmount } = renderSettings()
    await flushPromises()
    await advanceTimers(3000)
    expect(mocks.getEmbeddingConfig.mock.calls.length).toBeGreaterThanOrEqual(2)
    unmount()
    const callsAtUnmount = mocks.getEmbeddingConfig.mock.calls.length
    await advanceTimers(30_000)
    expect(mocks.getEmbeddingConfig).toHaveBeenCalledTimes(callsAtUnmount)
    expect(vi.getTimerCount()).toBe(0)
  })
})
