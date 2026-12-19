import { useState } from "react"

import type {
  ConversationDetail,
  ConversationSettingsUpdate,
} from "@workspace/shared/types/conversation"
import type {
  ContextOverrideSection,
  ContextPolicyId,
} from "@workspace/shared/lib/context-policy"
import { DEFAULT_COMPACTION_THRESHOLD, clampCompactionThreshold } from "@workspace/shared/lib/compaction"
import {
  DEFAULT_CONTEXT_POLICY,
  normalizeContextPolicy,
} from "@workspace/shared/lib/context-policy"

interface HistoriaUpdate {
  settings: ConversationSettingsUpdate
  nextThreshold: number
}

/**
 * Local state and diffing for the "Historia" dialog. A policy change never
 * touches the threshold state, and each field is only sent when it differs
 * from the stored conversation.
 */
export function useHistoriaSettings(current: ConversationDetail) {
  const [compactionThreshold, setCompactionThreshold] = useState(
    current.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD,
  )
  const [compactionThresholdExplicit, setCompactionThresholdExplicit] =
    useState(current.compactionThresholdExplicit ?? false)
  const [contextPolicy, setContextPolicy] = useState<ContextPolicyId>(() =>
    normalizeContextPolicy(current.contextPolicy),
  )
  const [memoryOverride, setMemoryOverride] = useState<number | null>(
    current.memoryOverride ?? null,
  )
  const [summaryOutputOverride, setSummaryOutputOverride] = useState<
    number | null
  >(current.summaryOutputOverride ?? null)
  const [summaryMemoryOverride, setSummaryMemoryOverride] = useState<
    number | null
  >(current.summaryMemoryOverride ?? null)

  const savedThreshold =
    current.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD
  const savedExplicit = current.compactionThresholdExplicit ?? false
  const savedPolicy = normalizeContextPolicy(current.contextPolicy)
  const savedMemoryOverride = current.memoryOverride ?? null
  const savedSummaryOutputOverride = current.summaryOutputOverride ?? null
  const savedSummaryMemoryOverride = current.summaryMemoryOverride ?? null

  const isDefaults =
    compactionThreshold === DEFAULT_COMPACTION_THRESHOLD &&
    !compactionThresholdExplicit &&
    contextPolicy === DEFAULT_CONTEXT_POLICY &&
    memoryOverride === null &&
    summaryOutputOverride === null &&
    summaryMemoryOverride === null

  const hasChanges =
    compactionThreshold !== savedThreshold ||
    compactionThresholdExplicit !== savedExplicit ||
    contextPolicy !== savedPolicy ||
    memoryOverride !== savedMemoryOverride ||
    summaryOutputOverride !== savedSummaryOutputOverride ||
    summaryMemoryOverride !== savedSummaryMemoryOverride

  const setOverride = (
    section: ContextOverrideSection,
    value: number | null,
  ) => {
    if (section === "memory") setMemoryOverride(value)
    else if (section === "summaryOutput") setSummaryOutputOverride(value)
    else setSummaryMemoryOverride(value)
  }

  const reset = () => {
    setCompactionThreshold(DEFAULT_COMPACTION_THRESHOLD)
    setCompactionThresholdExplicit(false)
    setContextPolicy(DEFAULT_CONTEXT_POLICY)
    setMemoryOverride(null)
    setSummaryOutputOverride(null)
    setSummaryMemoryOverride(null)
  }

  const buildUpdate = (): HistoriaUpdate => {
    const nextThreshold = clampCompactionThreshold(compactionThreshold)
    const settings: ConversationSettingsUpdate = {}
    if (nextThreshold !== savedThreshold) {
      settings.compactionThreshold = nextThreshold
    }
    if (compactionThresholdExplicit !== savedExplicit) {
      settings.compactionThresholdExplicit = compactionThresholdExplicit
    }
    if (contextPolicy !== savedPolicy) {
      settings.contextPolicy = contextPolicy
    }
    if (memoryOverride !== savedMemoryOverride) {
      settings.memoryOverride = memoryOverride
    }
    if (summaryOutputOverride !== savedSummaryOutputOverride) {
      settings.summaryOutputOverride = summaryOutputOverride
    }
    if (summaryMemoryOverride !== savedSummaryMemoryOverride) {
      settings.summaryMemoryOverride = summaryMemoryOverride
    }
    return { settings, nextThreshold }
  }

  return {
    compactionThreshold,
    setCompactionThreshold,
    compactionThresholdExplicit,
    setCompactionThresholdExplicit,
    contextPolicy,
    setContextPolicy,
    memoryOverride,
    setMemoryOverride,
    summaryOutputOverride,
    setSummaryOutputOverride,
    summaryMemoryOverride,
    setSummaryMemoryOverride,
    setOverride,
    isDefaults,
    hasChanges,
    reset,
    buildUpdate,
  }
}
