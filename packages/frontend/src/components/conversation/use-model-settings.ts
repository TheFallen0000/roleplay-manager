import { useState } from "react"

import type {
  ConversationDetail,
  ConversationSettingsUpdate,
} from "@workspace/shared/types/conversation"
import { clampOutputTokens } from "@workspace/shared/lib/inference"

import type { ModelUpdate } from "./model-selector"

interface BlockedByContextWindow {
  maxTokens: number
  window: number
}

interface ModelSettingsUpdate {
  settings: ConversationSettingsUpdate
  blocked: BlockedByContextWindow | null
}

/**
 * Local state and diffing for the "Modelo" dialog. Each field is only sent
 * when it differs from the stored conversation, and a manual window or model
 * change invalidates the applied working window.
 */
export function useModelSettings(current: ConversationDetail) {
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
  const [frequencyPenalty, setFrequencyPenalty] = useState(
    current.frequencyPenalty ?? 0,
  )
  const [presencePenalty, setPresencePenalty] = useState(
    current.presencePenalty ?? 0,
  )
  const [stopSequences, setStopSequences] = useState(
    current.stopSequences?.join(", ") ?? "",
  )

  const savedProvider = current.provider ?? "ollama"
  const savedContextWindow = current.contextWindow ?? null
  const savedWorkingWindow = current.workingWindow ?? null
  const savedTemperature = current.temperature ?? 0.7
  const savedMaxTokens = current.maxTokens ?? 2048
  const savedTopP = current.topP ?? 0.9
  const savedFrequencyPenalty = current.frequencyPenalty ?? 0
  const savedPresencePenalty = current.presencePenalty ?? 0
  const savedStopSequences = current.stopSequences?.join(", ") ?? ""

  const isDefaults =
    temperature === 0.7 &&
    maxTokens === 2048 &&
    topP === 0.9 &&
    frequencyPenalty === 0 &&
    presencePenalty === 0 &&
    stopSequences === ""

  const hasChanges =
    modelUpdate.provider !== savedProvider ||
    modelUpdate.providerInstanceId !== current.providerInstanceId ||
    modelUpdate.model !== current.model ||
    modelUpdate.contextWindow !== savedContextWindow ||
    modelUpdate.workingWindow !== savedWorkingWindow ||
    temperature !== savedTemperature ||
    maxTokens !== savedMaxTokens ||
    topP !== savedTopP ||
    frequencyPenalty !== savedFrequencyPenalty ||
    presencePenalty !== savedPresencePenalty ||
    stopSequences !== savedStopSequences

  const reset = () => {
    setTemperature(0.7)
    setMaxTokens(2048)
    setTopP(0.9)
    setFrequencyPenalty(0)
    setPresencePenalty(0)
    setStopSequences("")
  }

  const buildUpdate = (): ModelSettingsUpdate => {
    const window = modelUpdate.contextWindow
    const nextMaxTokens = clampOutputTokens(maxTokens)
    if (nextMaxTokens !== maxTokens) setMaxTokens(nextMaxTokens)
    if (window !== null && nextMaxTokens >= window) {
      return { settings: {}, blocked: { maxTokens: nextMaxTokens, window } }
    }
    const settings: ConversationSettingsUpdate = {}
    if (modelUpdate.provider !== savedProvider) {
      settings.provider = modelUpdate.provider ?? undefined
    }
    if (modelUpdate.providerInstanceId !== current.providerInstanceId) {
      settings.providerInstanceId = modelUpdate.providerInstanceId
    }
    if (modelUpdate.model !== current.model) settings.model = modelUpdate.model
    const contextWindowChanged = modelUpdate.contextWindow !== savedContextWindow
    const modelChanged =
      modelUpdate.model !== current.model ||
      modelUpdate.provider !== savedProvider ||
      modelUpdate.providerInstanceId !== current.providerInstanceId
    if (contextWindowChanged) settings.contextWindow = modelUpdate.contextWindow
    const nextWorkingWindow =
      (contextWindowChanged || modelChanged) &&
      modelUpdate.workingWindow === savedWorkingWindow
        ? null
        : modelUpdate.workingWindow
    if (nextWorkingWindow !== savedWorkingWindow) {
      settings.workingWindow = nextWorkingWindow
    }
    if (temperature !== savedTemperature) settings.temperature = temperature
    if (nextMaxTokens !== savedMaxTokens) settings.maxTokens = nextMaxTokens
    if (topP !== savedTopP) settings.topP = topP
    if (frequencyPenalty !== savedFrequencyPenalty) {
      settings.frequencyPenalty = frequencyPenalty
    }
    if (presencePenalty !== savedPresencePenalty) {
      settings.presencePenalty = presencePenalty
    }
    if (stopSequences !== savedStopSequences) {
      settings.stopSequences = stopSequences
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    }
    return { settings, blocked: null }
  }

  return {
    modelUpdate,
    setModelUpdate,
    temperature,
    setTemperature,
    maxTokens,
    setMaxTokens,
    topP,
    setTopP,
    frequencyPenalty,
    setFrequencyPenalty,
    presencePenalty,
    setPresencePenalty,
    stopSequences,
    setStopSequences,
    isDefaults,
    hasChanges,
    reset,
    buildUpdate,
  }
}
