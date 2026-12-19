import {
  clampCompactionThreshold,
  DEFAULT_COMPACTION_THRESHOLD,
  resolveCompactionTarget,
} from "./compaction"
import { resolveEffectiveWindow } from "./context-window"

export type ContextPolicyId = "fast" | "balanced" | "deep"

export const CONTEXT_POLICY_IDS: ContextPolicyId[] = [
  "fast",
  "balanced",
  "deep",
]

export const DEFAULT_CONTEXT_POLICY: ContextPolicyId = "balanced"

export interface ContextSectionBudget {
  /** Fraction of the effective window assigned to the section. */
  ratio: number
  min: number
  max: number
  /** Budget used when the context window is unknown. */
  fallback: number
}

export interface ContextPolicy {
  id: ContextPolicyId
  /** Memory section budget of the chat prompt. */
  memory: ContextSectionBudget
  /** Summary output budget (the summary text written into the prompt). */
  summaryOutput: ContextSectionBudget
  /** Memory section budget of the summary prompt. */
  summaryMemory: ContextSectionBudget
  /** Default compaction threshold/target for conversations without one. */
  compaction: { threshold: number; target: number }
}

/**
 * Budget split for the three conversation context policies. `balanced` keeps
 * the pre-S138 chat and compaction constants (0.12/0.10 memory/summary and
 * 80/60 compaction); `fast` and `deep` trade memory and summary room for speed
 * or depth. The policy never changes the provider, the model or the reply
 * reserve, it only repartitions the input window.
 */
export const CONTEXT_POLICIES: Record<ContextPolicyId, ContextPolicy> = {
  fast: {
    id: "fast",
    memory: { ratio: 0.06, min: 128, max: 1_024, fallback: 256 },
    summaryOutput: { ratio: 0.05, min: 128, max: 512, fallback: 128 },
    summaryMemory: { ratio: 0.06, min: 128, max: 1_024, fallback: 256 },
    compaction: { threshold: 70, target: 50 },
  },
  balanced: {
    id: "balanced",
    memory: { ratio: 0.12, min: 256, max: 2_048, fallback: 512 },
    summaryOutput: { ratio: 0.1, min: 256, max: 1_024, fallback: 256 },
    summaryMemory: { ratio: 0.12, min: 256, max: 2_048, fallback: 512 },
    compaction: { threshold: 80, target: 60 },
  },
  deep: {
    id: "deep",
    memory: { ratio: 0.18, min: 256, max: 4_096, fallback: 1_024 },
    summaryOutput: { ratio: 0.15, min: 256, max: 2_048, fallback: 512 },
    summaryMemory: { ratio: 0.18, min: 256, max: 4_096, fallback: 1_024 },
    compaction: { threshold: 90, target: 70 },
  },
}

export const isContextPolicy = (value: unknown): value is ContextPolicyId =>
  typeof value === "string" &&
  (CONTEXT_POLICY_IDS as string[]).includes(value)

export const normalizeContextPolicy = (value: unknown): ContextPolicyId =>
  isContextPolicy(value) ? value : DEFAULT_CONTEXT_POLICY

export const getContextPolicy = (value: unknown): ContextPolicy =>
  CONTEXT_POLICIES[normalizeContextPolicy(value)]

export type ContextOverrideSection = "memory" | "summaryOutput" | "summaryMemory"

export const CONTEXT_OVERRIDE_LIMITS: Record<
  ContextOverrideSection,
  { min: number; max: number }
> = {
  memory: { min: 0, max: 8192 },
  summaryOutput: { min: 0, max: 4096 },
  summaryMemory: { min: 0, max: 8192 },
}

/**
 * Clamps a manual section override to its shared range. Values are token
 * counts, so non-integers round like the legacy compaction threshold.
 */
export const clampContextOverride = (
  section: ContextOverrideSection,
  value: number,
): number => {
  const { min, max } = CONTEXT_OVERRIDE_LIMITS[section]
  // Deterministic defensive mapping for non-finite inputs. NaN and -Infinity
  // clamp to min (0 = disable the section) rather than yielding a garbage token
  // count; +Infinity clamps to max. NaN is unreachable in practice (Zod .int()
  // on the PATCH, JSON has no NaN, and every caller guards null first).
  if (Number.isNaN(value) || value === Number.NEGATIVE_INFINITY) return min
  if (value === Number.POSITIVE_INFINITY) return max
  return Math.min(max, Math.max(min, Math.round(value)))
}

export interface ContextSectionOverrides {
  memory?: number | null
  summaryOutput?: number | null
  summaryMemory?: number | null
}

export interface ContextOverrideResolution {
  requested: number
  applied: number
  clipped: boolean
}

export interface ContextBudgetOverrides {
  memory?: ContextOverrideResolution
  summaryOutput?: ContextOverrideResolution
  summaryMemory?: ContextOverrideResolution
}

export interface ContextBudgetPlan {
  /** Effective window used for every ratio; null when unknown. */
  window: number | null
  /** Reply tokens already excluded from `window` (0 in net mode). */
  outputReserve: number
  memoryBudget: number
  summaryOutputBudget: number
  summaryMemoryBudget: number
  compactionThreshold: number
  compactionTarget: number
  /** Resolution of the manual section overrides, when any is set. */
  overrides?: ContextBudgetOverrides
}

export interface ResolveContextBudgetInput {
  policy: ContextPolicyId | string | null | undefined
  contextWindow: number | null | undefined
  workingWindow?: number | null
  maxTokens?: number | null
  overrides?: ContextSectionOverrides
}

type BudgetRounding = "round" | "floor"

/**
 * Applies a section ratio to a window. `summaryOutput` floors to keep the S122
 * arithmetic exact (5735 * 0.10 = 573.5 -> 573); the memory sections round.
 */
const sectionBudget = (
  section: ContextSectionBudget,
  window: number | null,
  rounding: BudgetRounding = "round",
): number => {
  if (window === null) return section.fallback
  const raw = window * section.ratio
  const value = rounding === "floor" ? Math.floor(raw) : Math.round(raw)
  return Math.min(section.max, Math.max(section.min, value))
}

/**
 * Resolves the deterministic input budget for a conversation. The effective
 * window (S131) decides the room; each section clamps to its policy range and
 * the message history absorbs whatever is left, which is what compaction
 * already trims. With no window every section uses its policy fallback.
 */
export const resolveContextBudget = (
  input: ResolveContextBudgetInput,
): ContextBudgetPlan => {
  const policy = getContextPolicy(input.policy)
  const effective = resolveEffectiveWindow({
    contextWindow: input.contextWindow ?? null,
    workingWindow: input.workingWindow ?? null,
    maxTokens: input.maxTokens ?? null,
  })

  const memoryOverride = input.overrides?.memory ?? null
  const summaryOutputOverride = input.overrides?.summaryOutput ?? null
  const summaryMemoryOverride = input.overrides?.summaryMemory ?? null

  const policyMemory = sectionBudget(policy.memory, effective.window, "round")
  const policySummaryOutput = sectionBudget(
    policy.summaryOutput,
    effective.window,
    "floor",
  )
  const policySummaryMemory = sectionBudget(
    policy.summaryMemory,
    effective.window,
    "round",
  )

  const memoryRaw =
    memoryOverride !== null
      ? clampContextOverride("memory", memoryOverride)
      : policyMemory
  const summaryOutputRaw =
    summaryOutputOverride !== null
      ? clampContextOverride("summaryOutput", summaryOutputOverride)
      : policySummaryOutput
  const summaryMemoryBudget =
    summaryMemoryOverride !== null
      ? clampContextOverride("summaryMemory", summaryMemoryOverride)
      : policySummaryMemory

  let memoryBudget: number
  let summaryOutputBudget: number
  const hasWindowOverride =
    memoryOverride !== null || summaryOutputOverride !== null

  if (!hasWindowOverride) {
    // Preserve the S138 plan bit-for-bit when no window override is set.
    memoryBudget = policyMemory
    summaryOutputBudget = policySummaryOutput
  } else if (effective.window === null) {
    memoryBudget = memoryRaw
    summaryOutputBudget = summaryOutputRaw
  } else {
    // Clip summaryOutput first, then memory: both stay inside the effective
    // window minus the reply reserve, and clipping is deterministic.
    const maxSummaryOutput = Math.max(
      0,
      effective.window - effective.outputReserve - memoryRaw,
    )
    summaryOutputBudget = Math.min(summaryOutputRaw, maxSummaryOutput)
    const maxMemory = Math.max(0, effective.window - effective.outputReserve)
    memoryBudget = Math.min(memoryRaw, maxMemory)
  }

  const overrides: ContextBudgetOverrides = {}
  if (memoryOverride !== null) {
    overrides.memory = {
      requested: memoryRaw,
      applied: memoryBudget,
      clipped: memoryBudget !== memoryRaw,
    }
  }
  if (summaryOutputOverride !== null) {
    overrides.summaryOutput = {
      requested: summaryOutputRaw,
      applied: summaryOutputBudget,
      clipped: summaryOutputBudget !== summaryOutputRaw,
    }
  }
  if (summaryMemoryOverride !== null) {
    overrides.summaryMemory = {
      requested: summaryMemoryBudget,
      applied: summaryMemoryBudget,
      clipped: false,
    }
  }

  return {
    window: effective.window,
    outputReserve: effective.outputReserve,
    memoryBudget,
    summaryOutputBudget,
    summaryMemoryBudget,
    compactionThreshold: policy.compaction.threshold,
    compactionTarget: policy.compaction.target,
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
  }
}

export interface EffectiveCompaction {
  threshold: number
  target: number
}

/**
 * Legacy S138 rule: a threshold that differs from the default is treated as a
 * user-saved value. Kept for callers that predate the explicit flag.
 */
export const hasStoredCompactionThreshold = (
  compactionThreshold: number | null | undefined,
): compactionThreshold is number =>
  compactionThreshold != null &&
  Number.isFinite(compactionThreshold) &&
  clampCompactionThreshold(compactionThreshold) !== DEFAULT_COMPACTION_THRESHOLD

export const hasExplicitCompactionThreshold = (
  compactionThreshold: number | null | undefined,
  explicit: boolean | null | undefined,
): compactionThreshold is number =>
  explicit === true &&
  compactionThreshold != null &&
  Number.isFinite(compactionThreshold)

export interface CanonicalCompactionThreshold {
  threshold: number
  explicit: boolean
}

/**
 * Canonical pair invariant: explicit=false always stores the
 * `{ threshold: 80, explicit: false }` shape so older readers
 * (`threshold != 80`) keep interpreting it as policy.
 */
export const canonicalizeCompactionExplicit = (
  compactionThreshold: number | null | undefined,
  explicit: boolean | null | undefined,
): CanonicalCompactionThreshold => {
  if (
    explicit === true &&
    compactionThreshold != null &&
    Number.isFinite(compactionThreshold)
  ) {
    return {
      threshold: clampCompactionThreshold(compactionThreshold),
      explicit: true,
    }
  }
  return { threshold: DEFAULT_COMPACTION_THRESHOLD, explicit: false }
}

/**
 * An explicit threshold always wins, including an explicit 80; otherwise the
 * policy provides the threshold/target pair as-is. Callers that omit the flag
 * keep the legacy S138 rule for compatibility.
 */
export const resolveEffectiveCompaction = (input: {
  policy: ContextPolicyId | string | null | undefined
  compactionThreshold?: number | null
  compactionThresholdExplicit?: boolean | null
}): EffectiveCompaction => {
  const explicit =
    input.compactionThresholdExplicit === undefined
      ? hasStoredCompactionThreshold(input.compactionThreshold)
      : hasExplicitCompactionThreshold(
          input.compactionThreshold,
          input.compactionThresholdExplicit,
        )
  if (explicit) {
    const threshold = clampCompactionThreshold(input.compactionThreshold as number)
    return { threshold, target: resolveCompactionTarget(threshold) }
  }

  const policy = getContextPolicy(input.policy)
  return {
    threshold: policy.compaction.threshold,
    target: policy.compaction.target,
  }
}
