import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render as rtlRender, screen, cleanup, waitFor, within, fireEvent } from "@testing-library/react"
import * as React from "react"
import userEvent from "@testing-library/user-event"

import { hasTranslation, translate, type TranslationParams } from "@workspace/shared/i18n"
import type { ConversationDetail } from "@workspace/shared/types/conversation"
import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"

import { SettingsPanel } from "./settings-panel"
import { I18nProvider } from "@/lib/hooks/i18n-provider"

const render = (ui: React.ReactElement) =>
  rtlRender(<I18nProvider initialLocale="es">{ui}</I18nProvider>)

const mocks = vi.hoisted(() => ({
  updateConversationSettings: vi.fn(),
  getEmbeddingConfig: vi.fn(),
  modelUpdate: {
    provider: "ollama" as string | null,
    providerInstanceId: null as string | null,
    model: null as string | null,
    contextWindow: null as number | null,
    workingWindow: null as number | null,
  },
}))

vi.mock("@/lib/api/conversations", () => ({
  __esModule: true,
  updateConversationSettings: mocks.updateConversationSettings,
}))

vi.mock("@/lib/api/embeddings", () => ({
  __esModule: true,
  getEmbeddingConfig: mocks.getEmbeddingConfig,
}))

const translated = (key: string, params?: TranslationParams): string => {
  expect(hasTranslation("es", key)).toBe(true)
  const copy = translate("es", key, params)
  expect(copy).not.toBe(key)
  return copy
}

const embeddingConfig = (
  overrides: Partial<EmbeddingConfigDTO["messageRag"]> = {},
): EmbeddingConfigDTO => ({
  provider: "ollama", providerInstanceId: null, models: { ollama: "nomic-embed-text" }, hasApiKey: false,
  enabled: true, dimension: 8, status: { indexed: 5, missing: 1 }, targetLocality: "local",
  retry: { enabled: true, maxAttempts: 3 }, remoteReindexLimit: 200,
  reindex: { status: "idle", target: null, startedAt: null, finishedAt: null, indexed: 0, failed: 0, missing: null, errorCode: null },
  messageRag: {
    enabled: true, remoteMessageLimit: 200, status: { indexedMessages: 47, missingMessages: 23 },
    reindex: { status: "completed", target: { provider: "ollama", providerInstanceId: null, model: "nomic-embed-text" }, startedAt: "2026-12-20T10:00:00.000Z", finishedAt: "2026-12-20T10:02:00.000Z", indexed: 47, failed: 0, missing: 23, errorCode: null, limitReached: true },
    ...overrides,
  },
})

vi.mock("@/lib/stores/memory.store", () => ({
  __esModule: true,
  useMemoryStore: (selector: (state: { proposals: { status: string }[] }) => unknown) =>
    selector({ proposals: [] }),
}))

vi.mock("@/lib/stores/summary.store", () => ({
  __esModule: true,
  useSummaryStore: (selector: (state: { summaries: unknown[] }) => unknown) =>
    selector({ summaries: [] }),
}))

vi.mock("./model-selector", () => ({
  __esModule: true,
  ModelSelector: ({
    onChange,
  }: {
    onChange: (update: typeof mocks.modelUpdate) => void
  }) => {
    React.useEffect(() => {
      onChange(mocks.modelUpdate)
    }, [onChange])
    return <div data-testid="model-selector" />
  },
}))

vi.mock("./customization-tab", () => ({
  __esModule: true,
  CustomizationTab: () => <div data-testid="customization-tab" />,
}))

vi.mock("./summary-viewer", () => ({
  __esModule: true,
  SummaryViewer: () => null,
}))

vi.mock("./proposal-list", () => ({
  __esModule: true,
  ProposalList: () => null,
}))

vi.mock("./memory-list", () => ({
  __esModule: true,
  MemoryList: () => null,
}))

vi.mock("./memory-decay-card", () => ({
  __esModule: true,
  MemoryDecayCard: () => null,
}))

const baseConversation = (overrides: Partial<ConversationDetail> = {}): ConversationDetail => ({
  id: "conv-1",
  characterId: "char-1",
  characterName: "Test",
  profileImageAssetId: null,
  title: null,
  titleSource: null,
  model: null,
  provider: "ollama",
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  contextWindow: null,
  workingWindow: null,
  compactionThreshold: 80,
  compactionThresholdExplicit: false,
  memoryOverride: null,
  summaryOutputOverride: null,
  summaryMemoryOverride: null,
  contextPolicy: "balanced",
  temperature: null,
  maxTokens: null,
  topP: null,
  frequencyPenalty: null,
  presencePenalty: null,
  stopSequences: [],
  memoryProposalMode: "auto",
  customProfileImageAssetId: null,
  memoryDecayMode: "silent",
  memoryDecayThreshold: 2.8,
  memoryDecayAgeThreshold: 14,
  memoryDecaySpeed: 0.75,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  messages: [],
  ...overrides,
})

const renderPanel = (
  options: {
    onEnterFullscreen?: () => void
    current?: ConversationDetail
  } = {},
) => {
  const onSettingsChanged = vi.fn()
  render(
    <SettingsPanel
      conversationId="conv-1"
      current={options.current ?? baseConversation()}
      onSettingsChanged={onSettingsChanged}
      onEnterFullscreen={options.onEnterFullscreen}
    >
      <button type="button">Settings</button>
    </SettingsPanel>,
  )
  return { onSettingsChanged }
}

const openMenu = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Settings" }))
}

const openSection = async (menuItem: string) => {
  await openMenu()
  await userEvent.click(await screen.findByRole("menuitem", { name: menuItem }))
}

beforeEach(() => {
  mocks.updateConversationSettings.mockReset()
  mocks.updateConversationSettings.mockImplementation(
    async (_id: string, settings: Record<string, unknown>) =>
      ({ ...baseConversation(), ...settings }) as ConversationDetail,
  )
  mocks.getEmbeddingConfig.mockReset()
  mocks.getEmbeddingConfig.mockResolvedValue(embeddingConfig())
  mocks.modelUpdate = {
    provider: "ollama",
    providerInstanceId: null,
    model: null,
    contextWindow: null,
    workingWindow: null,
  }
  localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe("SettingsPanel", () => {
  it("shows the three sections when the trigger is opened", async () => {
    renderPanel()
    await openMenu()

    expect(await screen.findByRole("menuitem", { name: "Historia" })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: "Modelo" })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: "Personalización" })).toBeInTheDocument()
  })

  it("shows the Fullscreen entry with a handler and calls it", async () => {
    const onEnterFullscreen = vi.fn()
    renderPanel({ onEnterFullscreen })
    await openMenu()

    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Pantalla completa" }),
    )

    expect(onEnterFullscreen).toHaveBeenCalledTimes(1)
  })

  it("hides the Fullscreen entry when no handler is provided", async () => {
    renderPanel()
    await openMenu()

    expect(
      screen.queryByRole("menuitem", { name: "Pantalla completa" }),
    ).not.toBeInTheDocument()
  })

  it("opens the Historia dialog with the accordion and a footer", async () => {
    renderPanel()
    await openSection("Historia")

    const dialog = screen.getByRole("dialog", { name: "Historia del chat" })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Modo de gestión de memorias/ })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Restablecer valores" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Aplicar cambios" })).toBeInTheDocument()
  })

  it("keeps the Historia accordion closed by default and opens items on click", async () => {
    renderPanel()
    await openSection("Historia")

    expect(screen.queryByText("Modo de memorias")).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: /Modo de gestión de memorias/ }))
    expect(await screen.findByText("Modo de memorias")).toBeInTheDocument()
  })

  it("opens the Modelo dialog with the model selector and a footer", async () => {
    renderPanel()
    await openSection("Modelo")

    expect(screen.getByRole("dialog", { name: "Modelo" })).toBeInTheDocument()
    expect(screen.getByTestId("model-selector")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Restablecer valores" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Aplicar cambios" })).toBeInTheDocument()
  })

  it("opens the Personalización dialog without a footer", async () => {
    renderPanel()
    await openSection("Personalización")

    expect(screen.getByRole("dialog", { name: "Personalización" })).toBeInTheDocument()
    expect(screen.getByTestId("customization-tab")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Aplicar cambios" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Restablecer valores" })).not.toBeInTheDocument()
  })

  it("saves model settings from the Modelo dialog", async () => {
    const { onSettingsChanged } = renderPanel()
    await openSection("Modelo")

    const maxTokens = screen.getByLabelText<HTMLInputElement>("Max tokens")
    fireEvent.change(maxTokens, { target: { value: "5555" } })

    await userEvent.click(screen.getByRole("button", { name: "Aplicar cambios" }))

    await waitFor(() => {
      expect(mocks.updateConversationSettings).toHaveBeenCalledWith("conv-1", {
        maxTokens: 5555,
      })
    })
    await waitFor(() => {
      expect(onSettingsChanged).toHaveBeenCalledWith(
        expect.objectContaining({ maxTokens: 5555 }),
      )
    })
  })

  it("saves the raw window and the working window from the Modelo dialog", async () => {
    mocks.modelUpdate = {
      provider: "ollama",
      providerInstanceId: null,
      model: null,
      contextWindow: 32_768,
      workingWindow: 29_082,
    }
    renderPanel()
    await openSection("Modelo")

    const apply = screen.getByRole("button", { name: "Aplicar cambios" })
    await waitFor(() => expect(apply).toBeEnabled())
    await userEvent.click(apply)

    await waitFor(() => {
      expect(mocks.updateConversationSettings).toHaveBeenCalledWith("conv-1", {
        contextWindow: 32_768,
        workingWindow: 29_082,
      })
    })
  })

  it("saves a cleared working window", async () => {
    mocks.modelUpdate = {
      provider: "ollama",
      providerInstanceId: null,
      model: null,
      contextWindow: 32_768,
      workingWindow: null,
    }
    renderPanel({
      current: baseConversation({
        contextWindow: 32_768,
        workingWindow: 29_082,
      }),
    })
    await openSection("Modelo")

    const apply = screen.getByRole("button", { name: "Aplicar cambios" })
    await waitFor(() => expect(apply).toBeEnabled())
    await userEvent.click(apply)

    await waitFor(() => {
      expect(mocks.updateConversationSettings).toHaveBeenCalledWith("conv-1", {
        workingWindow: null,
      })
    })
  })

  it("resets model fields after confirmation", async () => {
    renderPanel()
    await openSection("Modelo")

    const maxTokens = screen.getByLabelText("Max tokens")
    fireEvent.change(maxTokens, { target: { value: "5555" } })

    await userEvent.click(screen.getByRole("button", { name: "Restablecer valores" }))

    const confirm = within(await screen.findByRole("dialog", { name: "Restablecer valores" }))
    await userEvent.click(confirm.getByRole("button", { name: "Restablecer" }))

    expect((screen.getByLabelText("Max tokens") as HTMLInputElement).value).toBe("2048")
  })

  it("saves the compaction threshold from the Historia dialog in manual mode", async () => {
    renderPanel()
    await openSection("Historia")

    await userEvent.click(screen.getByRole("button", { name: /Resúmenes/ }))

    const threshold = await screen.findByLabelText(/Umbral/)
    const policySwitch = screen.getByRole("switch", {
      name: "Usar política para el umbral",
    })
    expect(policySwitch).toBeChecked()
    expect(threshold).toBeDisabled()

    await userEvent.click(policySwitch)
    expect(threshold).toBeEnabled()
    fireEvent.change(threshold, { target: { value: "60" } })

    await userEvent.click(screen.getByRole("button", { name: "Aplicar cambios" }))

    await waitFor(() => {
      expect(mocks.updateConversationSettings).toHaveBeenCalledWith("conv-1", {
        compactionThreshold: 60,
        compactionThresholdExplicit: true,
      })
    })
  })

  it("resets the compaction threshold to use the policy", async () => {
    renderPanel({
      current: baseConversation({
        compactionThreshold: 85,
        compactionThresholdExplicit: true,
      }),
    })
    await openSection("Historia")
    await userEvent.click(screen.getByRole("button", { name: /Resúmenes/ }))

    const policySwitch = await screen.findByRole("switch", {
      name: "Usar política para el umbral",
    })
    expect(policySwitch).not.toBeChecked()
    await userEvent.click(policySwitch)
    await userEvent.click(screen.getByRole("button", { name: "Aplicar cambios" }))

    await waitFor(() => {
      expect(mocks.updateConversationSettings).toHaveBeenCalledWith("conv-1", {
        compactionThresholdExplicit: false,
      })
    })
  })

  it("integrates the context overrides card in the Historia dialog", async () => {
    renderPanel({
      current: baseConversation({ memoryOverride: 500 }),
    })
    await openSection("Historia")
    await userEvent.click(screen.getByRole("button", { name: /Resúmenes/ }))

    const memory = await screen.findByLabelText("Memoria (tokens)")
    expect(memory).toHaveValue(500)
    expect(
      screen.getByRole("switch", { name: "Usar política para memoria" }),
    ).not.toBeChecked()
    expect(
      screen.getByRole("switch", {
        name: "Usar política para salida del resumen",
      }),
    ).toBeChecked()

    fireEvent.change(memory, { target: { value: "700" } })
    await userEvent.click(screen.getByRole("button", { name: "Aplicar cambios" }))

    await waitFor(() => {
      expect(mocks.updateConversationSettings).toHaveBeenCalledWith("conv-1", {
        memoryOverride: 700,
      })
    })
  })

  it("saves the context policy from the Historia dialog without resetting the threshold", async () => {
    renderPanel()
    await openSection("Historia")

    await userEvent.click(screen.getByRole("button", { name: /Resúmenes/ }))

    const policy = await screen.findByRole("combobox", {
      name: "Política de contexto",
    })
    await userEvent.click(policy)
    await userEvent.click(
      await screen.findByRole("option", { name: /Profunda/ }),
    )

    await userEvent.click(screen.getByRole("button", { name: "Aplicar cambios" }))

    await waitFor(() => {
      expect(mocks.updateConversationSettings).toHaveBeenCalledWith("conv-1", {
        contextPolicy: "deep",
      })
    })
  })

  it("does not persist a last-opened-section value", async () => {
    renderPanel()
    await openSection("Modelo")

    expect(localStorage.getItem("settings-tab:conv-1")).toBeNull()
  })

  it("shows a read-only message RAG status card in Historia", async () => {
    renderPanel()
    await openSection("Historia")
    await userEvent.click(screen.getByRole("button", { name: /Resúmenes/ }))
    expect(await screen.findByText(translated("settings.messageRagStatusCard"))).toBeInTheDocument()
    expect(hasTranslation("es", "settings.messageRagStatusMissing")).toBe(true)
    expect(screen.getByText(translated("settings.messageRagStatusEnabled"))).toBeInTheDocument()
    expect(screen.getAllByText(/nomic-embed-text/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/\b47\b/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/\b23\b/).length).toBeGreaterThan(0)
    expect(screen.getByText(translated("providers.messageRagLimitReached"))).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /proveedor|embedding/i })).toHaveAttribute("href", "/settings/providers")
    expect(screen.queryByRole("checkbox", { name: translated("providers.messageRagToggle") })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(translated("providers.messageRagRemoteLimit"))).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: translated("providers.messageRagReindex") })).not.toBeInTheDocument()
    expect(screen.queryByText(/settings\.messageRag/)).not.toBeInTheDocument()
  })

  it("shows the message RAG card disabled when effective RAG is off", async () => {
    mocks.getEmbeddingConfig.mockResolvedValue(embeddingConfig({ enabled: false, status: { indexedMessages: 0, missingMessages: 0 } }))
    renderPanel()
    await openSection("Historia")
    await userEvent.click(screen.getByRole("button", { name: /Resúmenes/ }))
    expect(await screen.findByText(translated("settings.messageRagStatusDisabled"))).toBeInTheDocument()
    expect(screen.queryByText(translated("settings.messageRagStatusEnabled"))).not.toBeInTheDocument()
  })
})