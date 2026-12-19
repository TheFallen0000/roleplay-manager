import { useState, type ReactElement } from "react"
import { toast } from "@workspace/ui/components/sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui/components/accordion"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { BookOpenTextIcon, CpuIcon, Maximize2Icon, PaletteIcon, SettingsIcon, UserRoundIcon } from "lucide-react"

import type {
  ConversationDetail,
  ConversationSettingsUpdate,
  MemoryProposalMode,
  TitleSource,
} from "@workspace/shared/types/conversation"
import { clampOutputTokens } from "@workspace/shared/lib/inference"
import { getContextPolicy, resolveContextBudget } from "@workspace/shared/lib/context-policy"

import { updateConversationSettings } from "@/lib/api/conversations"
import { ApiClientError } from "@/lib/api/client"
import { useMemoryStore } from "@/lib/stores/memory.store"
import { useSummaryStore } from "@/lib/stores/summary.store"
import { SummaryViewer } from "./summary-viewer"
import { InferenceParamsCard } from "./inference-params-card"
import { CompactionSettingsCard } from "./compaction-settings-card"
import { ContextOverridesCard } from "./context-overrides-card"
import { ContextPolicyCard } from "./context-policy-card"
import { MemoryModeCard } from "./memory-mode-card"
import { MemoryDecayCard } from "./memory-decay-card"
import { ProposalList } from "./proposal-list"
import { MemoryList } from "./memory-list"
import { usePersistedStringList } from "@/lib/hooks/use-persisted-string-list"
import { useTranslation } from "@/lib/hooks/use-translation"
import { ModelSelector, type ModelUpdate } from "./model-selector"
import { CustomizationTab } from "./customization-tab"
import { PlayerCharacterCard } from "./player-character-card"
import { useHistoriaSettings } from "./use-historia-settings"

type SettingsSection = "historia" | "modelo" | "personalizacion" | "persona"

interface SettingsPanelProps {
  conversationId: string
  current: ConversationDetail
  onSettingsChanged: (updated: ConversationDetail) => void
  onTitleGenerated?: (title: string, titleSource: TitleSource) => void
  /** Refreshes the chat context usage after a summary changes. */
  onSummaryChanged?: () => void | Promise<void>
  /** Shows the "Fullscreen" entry in the menu when provided. */
  onEnterFullscreen?: () => void
  children?: React.ReactNode
}

interface ActionsFooterProps {
  hasChanges: boolean
  saving: boolean
  onSave: () => void
  onReset: () => void
}

function ActionsFooter({ hasChanges, saving, onSave, onReset }: ActionsFooterProps) {
  const { t } = useTranslation()

  return (
    <DialogFooter>
      <Button variant="outline" onClick={onReset} disabled={saving}>
        {t("settings.resetFooter")}
      </Button>
      <Button onClick={onSave} disabled={!hasChanges || saving}>
        {saving ? <Spinner /> : null}
        {t("settings.apply")}
      </Button>
    </DialogFooter>
  )
}

export function SettingsPanel({
  conversationId,
  current,
  onSettingsChanged,
  onTitleGenerated,
  onSummaryChanged,
  onEnterFullscreen,
  children,
}: SettingsPanelProps) {
  const { t } = useTranslation()
  const [section, setSection] = useState<SettingsSection | null>(null)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [resetTarget, setResetTarget] = useState<SettingsSection | null>(null)

  const [modelUpdate, setModelUpdate] = useState<ModelUpdate>({
    provider: current.provider ?? "ollama",
    providerInstanceId: current.providerInstanceId ?? null,
    model: current.model,
    contextWindow: current.contextWindow ?? null,
    workingWindow: current.workingWindow ?? null,
  })
  const [temperature, setTemperature] = useState(current.temperature ?? 0.7)
  const [maxTokens, setMaxTokens] = useState(current.maxTokens ?? 2048)
  const [topP, setTopP] = useState(current.topP ?? 0.9)
  const [frequencyPenalty, setFrequencyPenalty] = useState(current.frequencyPenalty ?? 0)
  const [presencePenalty, setPresencePenalty] = useState(current.presencePenalty ?? 0)
  const [stopSequences, setStopSequences] = useState(current.stopSequences?.join(", ") ?? "")
  const historia = useHistoriaSettings(current)

  const [saving, setSaving] = useState(false)
  const policyPlan = resolveContextBudget({ policy: historia.contextPolicy, contextWindow: current.contextWindow, workingWindow: current.workingWindow ?? null, maxTokens: current.maxTokens })
  const policyCompactionThreshold = getContextPolicy(historia.contextPolicy).compaction.threshold

  const pendingCount = useMemoryStore((s) => s.proposals.filter((p) => p.status === "pending").length)
  const summaryCount = useSummaryStore((s) => s.summaries.length)

  const [openSections, setOpenSections] = usePersistedStringList({
    scope: conversationId,
    key: "settings-accordion",
    defaultValue: [],
    validateItem: (v) => v === "mode" || v === "proposals" || v === "memories" || v === "summaries" || v === "decay",
  })

  const isModeloDefaults =
    temperature === 0.7 && maxTokens === 2048 && topP === 0.9 &&
    frequencyPenalty === 0 && presencePenalty === 0 &&
    stopSequences === ""

  const modeloHasChanges =
    modelUpdate.provider !== (current.provider ?? "ollama") ||
    modelUpdate.providerInstanceId !== current.providerInstanceId ||
    modelUpdate.model !== current.model ||
    modelUpdate.contextWindow !== (current.contextWindow ?? null) ||
    modelUpdate.workingWindow !== (current.workingWindow ?? null) ||
    temperature !== (current.temperature ?? 0.7) ||
    maxTokens !== (current.maxTokens ?? 2048) ||
    topP !== (current.topP ?? 0.9) ||
    frequencyPenalty !== (current.frequencyPenalty ?? 0) ||
    presencePenalty !== (current.presencePenalty ?? 0) ||
    stopSequences !== (current.stopSequences?.join(", ") ?? "")

  const persistSettings = async (settings: ConversationSettingsUpdate) => {
    setSaving(true)
    try {
      const updated = await updateConversationSettings(conversationId, settings)
      onSettingsChanged(updated)
      toast.success(t("settings.saved"), {
        description: t("settings.savedDescription"),
      })
    } catch (error) {
      const message = error instanceof ApiClientError ? `[${error.code}] ${error.message}` : t("common.unknownError")
      toast.error(t("settings.saveFailed"), { description: message })
    } finally {
      setSaving(false)
    }
  }

  const resetModeloValues = () => {
    setTemperature(0.7)
    setMaxTokens(2048)
    setTopP(0.9)
    setFrequencyPenalty(0)
    setPresencePenalty(0)
    setStopSequences("")
  }

  const handleModeloReset = () => {
    if (isModeloDefaults) {
      resetModeloValues()
    } else {
      setResetTarget("modelo")
      setResetConfirmOpen(true)
    }
  }

  const handleHistoriaReset = () => {
    if (historia.isDefaults) {
      historia.reset()
    } else {
      setResetTarget("historia")
      setResetConfirmOpen(true)
    }
  }

  const doReset = () => {
    if (resetTarget === "modelo") {
      resetModeloValues()
    } else if (resetTarget === "historia") {
      historia.reset()
    }
    setResetConfirmOpen(false)
  }

  const handleSaveModelo = async () => {
    const window = modelUpdate.contextWindow
    const nextMaxTokens = clampOutputTokens(maxTokens)
    if (nextMaxTokens !== maxTokens) setMaxTokens(nextMaxTokens)
    if (window !== null && nextMaxTokens >= window) {
      toast.error(
        t("settings.compactionMaxTokensBlocked", {
          maxTokens: nextMaxTokens,
          window,
        }),
      )
      return
    }
    const settings: ConversationSettingsUpdate = {}
    if (modelUpdate.provider !== (current.provider ?? "ollama")) {
      settings.provider = modelUpdate.provider ?? undefined
    }
    if (modelUpdate.providerInstanceId !== current.providerInstanceId) {
      settings.providerInstanceId = modelUpdate.providerInstanceId
    }
    if (modelUpdate.model !== current.model) settings.model = modelUpdate.model
    const contextWindowChanged =
      modelUpdate.contextWindow !== (current.contextWindow ?? null)
    const modelChanged =
      modelUpdate.model !== current.model ||
      modelUpdate.provider !== (current.provider ?? "ollama") ||
      modelUpdate.providerInstanceId !== current.providerInstanceId
    if (contextWindowChanged) settings.contextWindow = modelUpdate.contextWindow
    // A manual window or model change invalidates the applied working window.
    const nextWorkingWindow =
      (contextWindowChanged || modelChanged) &&
      modelUpdate.workingWindow === (current.workingWindow ?? null)
        ? null
        : modelUpdate.workingWindow
    if (nextWorkingWindow !== (current.workingWindow ?? null))
      settings.workingWindow = nextWorkingWindow
    if (temperature !== (current.temperature ?? 0.7)) settings.temperature = temperature
    if (nextMaxTokens !== (current.maxTokens ?? 2048))
      settings.maxTokens = nextMaxTokens
    if (topP !== (current.topP ?? 0.9)) settings.topP = topP
    if (frequencyPenalty !== (current.frequencyPenalty ?? 0))
      settings.frequencyPenalty = frequencyPenalty
    if (presencePenalty !== (current.presencePenalty ?? 0))
      settings.presencePenalty = presencePenalty
    if (stopSequences !== (current.stopSequences?.join(", ") ?? ""))
      settings.stopSequences = stopSequences.split(",").map((s) => s.trim()).filter(Boolean)
    await persistSettings(settings)
  }

  const handleSaveHistoria = async () => {
    const { settings, nextThreshold } = historia.buildUpdate()
    if (nextThreshold !== historia.compactionThreshold) {
      historia.setCompactionThreshold(nextThreshold)
    }
    await persistSettings(settings)
  }

  const handleMemoryModeChange = async (mode: MemoryProposalMode) => {
    try {
      const updated = await updateConversationSettings(conversationId, {
        memoryProposalMode: mode,
      })
      onSettingsChanged(updated)
      toast.success(t("settings.memoryModeUpdated"))
    } catch (error) {
      const message = error instanceof ApiClientError ? `[${error.code}] ${error.message}` : t("common.unknownError")
      toast.error(t("settings.memoryModeFailed"), { description: message })
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            children
              ? (children as ReactElement)
              : <Button variant="ghost" size="icon" data-icon="inline-start"><SettingsIcon /></Button>
          }
        />
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem onClick={() => setSection("historia")}>
            <BookOpenTextIcon />
            {t("settings.menuHistory")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setSection("modelo")}>
            <CpuIcon />
            {t("settings.menuModel")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setSection("personalizacion")}>
            <PaletteIcon />
            {t("settings.menuCustomization")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setSection("persona")}>
            <UserRoundIcon />
            {t("settings.menuPersona")}
          </DropdownMenuItem>
          {onEnterFullscreen ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onEnterFullscreen}>
                <Maximize2Icon />
                {t("chat.fullscreen")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={section === "historia"} onOpenChange={(open) => setSection(open ? "historia" : null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader className="pr-8">
            <DialogTitle>{t("settings.historyTitle")}</DialogTitle>
            <DialogDescription>
              {t("settings.historyDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-4 max-h-[60vh] overflow-y-auto px-4">
            <Accordion value={openSections} onValueChange={setOpenSections} multiple>
              <AccordionItem value="mode">
                <AccordionTrigger>{t("settings.memoryMode")}</AccordionTrigger>
                <AccordionContent>
                  <MemoryModeCard
                    current={current.memoryProposalMode}
                    onChange={handleMemoryModeChange}
                  />
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="proposals">
                <AccordionTrigger className="flex items-center gap-2">
                  {t("settings.proposals")}
                  {pendingCount > 0 ? (
                    <Badge>{pendingCount}</Badge>
                  ) : null}
                </AccordionTrigger>
                <AccordionContent>
                  <ProposalList conversationId={conversationId} />
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="summaries">
                <AccordionTrigger className="flex items-center gap-2">
                  {t("settings.summaries")}
                  {summaryCount > 0 ? (
                    <Badge>{summaryCount}</Badge>
                  ) : null}
                </AccordionTrigger>
                <AccordionContent className="flex flex-col gap-4">
                  <ContextPolicyCard
                    value={historia.contextPolicy}
                    onChange={historia.setContextPolicy}
                  />
                  <CompactionSettingsCard
                    value={historia.compactionThreshold}
                    policyThreshold={policyCompactionThreshold}
                    explicit={historia.compactionThresholdExplicit}
                    contextWindow={current.contextWindow}
                    onChange={historia.setCompactionThreshold}
                    onExplicitChange={historia.setCompactionThresholdExplicit}
                  />
                  <ContextOverridesCard
                    overrides={{ memory: historia.memoryOverride, summaryOutput: historia.summaryOutputOverride, summaryMemory: historia.summaryMemoryOverride }}
                    budgets={{ memory: policyPlan.memoryBudget, summaryOutput: policyPlan.summaryOutputBudget, summaryMemory: policyPlan.summaryMemoryBudget }}
                    contextWindow={current.contextWindow}
                    onChange={historia.setOverride}
                  />
                  <SummaryViewer
                    conversationId={conversationId}
                    onTitleGenerated={onTitleGenerated}
                    onSummaryChanged={onSummaryChanged}
                  />
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="decay">
                <AccordionTrigger>{t("settings.decay")}</AccordionTrigger>
                <AccordionContent>
                  <MemoryDecayCard
                    conversationId={conversationId}
                    current={current}
                    onSettingsChanged={onSettingsChanged}
                  />
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="memories">
                <AccordionTrigger>{t("settings.memories")}</AccordionTrigger>
                <AccordionContent>
                  <MemoryList conversationId={conversationId} conversation={current} />
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </div>
          <ActionsFooter
            hasChanges={historia.hasChanges}
            saving={saving}
            onSave={handleSaveHistoria}
            onReset={handleHistoriaReset}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={section === "modelo"} onOpenChange={(open) => setSection(open ? "modelo" : null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader className="pr-8">
            <DialogTitle>{t("settings.modelTitle")}</DialogTitle>
            <DialogDescription>
              {t("settings.modelDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-4 max-h-[60vh] overflow-y-auto px-4 pb-0.5">
            <ModelSelector
              current={current}
              onChange={setModelUpdate}
            />
            <div className="h-4"></div>
            <InferenceParamsCard
              temperature={temperature}
              topP={topP}
              frequencyPenalty={frequencyPenalty}
              presencePenalty={presencePenalty}
              maxTokens={maxTokens}
              contextWindow={modelUpdate.contextWindow}
              stopSequences={stopSequences}
              onTemperatureChange={setTemperature}
              onTopPChange={setTopP}
              onFrequencyPenaltyChange={setFrequencyPenalty}
              onPresencePenaltyChange={setPresencePenalty}
              onMaxTokensChange={setMaxTokens}
              onStopSequencesChange={setStopSequences}
            />
          </div>
          <ActionsFooter
            hasChanges={modeloHasChanges}
            saving={saving}
            onSave={handleSaveModelo}
            onReset={handleModeloReset}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={section === "personalizacion"} onOpenChange={(open) => setSection(open ? "personalizacion" : null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader className="pr-8">
            <DialogTitle>{t("settings.customizationTitle")}</DialogTitle>
            <DialogDescription>
              {t("settings.customizationDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-4 max-h-[60vh] overflow-y-auto px-4">
            <CustomizationTab
              conversation={current}
              onSettingsChanged={onSettingsChanged}
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={section === "persona"} onOpenChange={(open) => setSection(open ? "persona" : null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader className="pr-8">
            <DialogTitle>{t("settings.personaTitle")}</DialogTitle>
            <DialogDescription>
              {t("settings.personaDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-4 max-h-[60vh] overflow-y-auto px-4">
            <PlayerCharacterCard
              conversation={current}
              onSettingsChanged={onSettingsChanged}
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={resetConfirmOpen} onOpenChange={setResetConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("settings.resetTitle")}</DialogTitle>
            <DialogDescription>
              {t("settings.resetDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setResetConfirmOpen(false)}>{t("common.cancel")}</Button>
            <Button onClick={doReset}>{t("settings.reset")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}