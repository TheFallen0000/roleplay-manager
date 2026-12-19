import { describe, expect, it } from "vitest"

import {
  CONTEXT_OVERRIDE_LIMITS,
  canonicalizeCompactionExplicit,
  clampContextOverride,
  hasExplicitCompactionThreshold,
  resolveContextBudget,
  resolveEffectiveCompaction,
} from "@workspace/shared/lib/context-policy"

describe("CONTEXT_OVERRIDE_LIMITS and clampContextOverride", () => {
  it("exposes the shared per-section limits", () => {
    expect(CONTEXT_OVERRIDE_LIMITS).toEqual({
      memory: { min: 0, max: 8192 },
      summaryOutput: { min: 0, max: 4096 },
      summaryMemory: { min: 0, max: 8192 },
    })
  })

  it("clamps each section to its range and rounds non-integers", () => {
    expect(clampContextOverride("memory", 9999)).toBe(8192)
    expect(clampContextOverride("memory", -5)).toBe(0)
    expect(clampContextOverride("memory", 0)).toBe(0)
    expect(clampContextOverride("memory", 1234)).toBe(1234)
    expect(clampContextOverride("memory", 100.6)).toBe(101)

    expect(clampContextOverride("summaryOutput", 5000)).toBe(4096)
    expect(clampContextOverride("summaryOutput", 4096)).toBe(4096)
    expect(clampContextOverride("summaryOutput", -1)).toBe(0)
    expect(clampContextOverride("summaryOutput", 127.5)).toBe(128)

    expect(clampContextOverride("summaryMemory", 9000)).toBe(8192)
    expect(clampContextOverride("summaryMemory", 1500)).toBe(1500)
    expect(clampContextOverride("summaryMemory", -0.4)).toBe(0)
  })

  it("maps non-finite inputs to the section bounds", () => {
    expect(clampContextOverride("memory", Number.NaN)).toBe(0)
    expect(clampContextOverride("memory", Number.POSITIVE_INFINITY)).toBe(8192)
    expect(clampContextOverride("memory", Number.NEGATIVE_INFINITY)).toBe(0)
  })
})

describe("resolveContextBudget overrides", () => {
  const budget = (params: {
    policy: "fast" | "balanced" | "deep"
    contextWindow: number | null
    workingWindow?: number | null
    maxTokens?: number | null
    overrides?: {
      memory?: number | null
      summaryOutput?: number | null
      summaryMemory?: number | null
    }
  }) =>
    resolveContextBudget({
      policy: params.policy,
      contextWindow: params.contextWindow,
      workingWindow: params.workingWindow ?? null,
      maxTokens: params.maxTokens ?? null,
      ...(params.overrides !== undefined
        ? { overrides: params.overrides }
        : {}),
    })

  it("lets an override win over the policy and reports applied values", () => {
    const plan = budget({
      policy: "balanced",
      contextWindow: 8_000,
      maxTokens: 2_048,
      overrides: {
        memory: 1_500,
        summaryOutput: 600,
        summaryMemory: 900,
      },
    })

    expect(plan).toMatchObject({
      memoryBudget: 1_500,
      summaryOutputBudget: 600,
      summaryMemoryBudget: 900,
      overrides: {
        memory: { requested: 1_500, applied: 1_500, clipped: false },
        summaryOutput: { requested: 600, applied: 600, clipped: false },
        summaryMemory: { requested: 900, applied: 900, clipped: false },
      },
    })
  })

  it("treats null overrides as the policy and equals the no-override plan", () => {
    const withoutOverrides = budget({
      policy: "balanced",
      contextWindow: 8_000,
      maxTokens: 2_048,
    })
    const withNulls = budget({
      policy: "balanced",
      contextWindow: 8_000,
      maxTokens: 2_048,
      overrides: {
        memory: null,
        summaryOutput: null,
        summaryMemory: null,
      },
    })

    expect(withNulls).toEqual(withoutOverrides)
    expect(withNulls).toMatchObject({
      memoryBudget: 960,
      summaryOutputBudget: 800,
      summaryMemoryBudget: 960,
    })
  })

  it("accepts 0 to disable a section", () => {
    const plan = budget({
      policy: "balanced",
      contextWindow: 8_000,
      maxTokens: 2_048,
      overrides: { memory: 0, summaryOutput: 0, summaryMemory: 0 },
    })

    expect(plan).toMatchObject({
      memoryBudget: 0,
      summaryOutputBudget: 0,
      summaryMemoryBudget: 0,
      overrides: {
        memory: { requested: 0, applied: 0, clipped: false },
        summaryOutput: { requested: 0, applied: 0, clipped: false },
        summaryMemory: { requested: 0, applied: 0, clipped: false },
      },
    })
  })

  it("clips summaryOutput first and then memory to keep the window sum", () => {
    const plan = budget({
      policy: "balanced",
      contextWindow: 4_000,
      maxTokens: 500,
      overrides: {
        memory: 3_000,
        summaryOutput: 3_000,
        summaryMemory: 500,
      },
    })

    expect(plan).toMatchObject({
      window: 4_000,
      outputReserve: 500,
      memoryBudget: 3_000,
      summaryOutputBudget: 500,
      summaryMemoryBudget: 500,
      overrides: {
        memory: { requested: 3_000, applied: 3_000, clipped: false },
        summaryOutput: { requested: 3_000, applied: 500, clipped: true },
        summaryMemory: { requested: 500, applied: 500, clipped: false },
      },
    })
    expect(
      plan.memoryBudget + plan.summaryOutputBudget + plan.outputReserve,
    ).toBeLessThanOrEqual(plan.window ?? 0)
  })

  it("clips memory against the window minus the output reserve", () => {
    const plan = budget({
      policy: "balanced",
      contextWindow: 1_000,
      maxTokens: 500,
      overrides: {
        memory: 2_000,
        summaryOutput: 800,
        summaryMemory: 500,
      },
    })

    expect(plan).toMatchObject({
      window: 1_000,
      outputReserve: 500,
      memoryBudget: 500,
      summaryOutputBudget: 0,
      overrides: {
        memory: { requested: 2_000, applied: 500, clipped: true },
        summaryOutput: { requested: 800, applied: 0, clipped: true },
      },
    })
    expect(
      plan.memoryBudget + plan.summaryOutputBudget + plan.outputReserve,
    ).toBeLessThanOrEqual(plan.window ?? 0)
  })

  it("uses a clamped override as a fixed value when the window is unknown", () => {
    const plan = budget({
      policy: "balanced",
      contextWindow: null,
      overrides: {
        memory: 700,
        summaryOutput: 400,
        summaryMemory: 600,
      },
    })

    expect(plan).toMatchObject({
      window: null,
      memoryBudget: 700,
      summaryOutputBudget: 400,
      summaryMemoryBudget: 600,
      overrides: {
        memory: { requested: 700, applied: 700, clipped: false },
        summaryOutput: { requested: 400, applied: 400, clipped: false },
        summaryMemory: { requested: 600, applied: 600, clipped: false },
      },
    })

    const clamped = budget({
      policy: "balanced",
      contextWindow: null,
      overrides: { memory: 9999, summaryOutput: 5000, summaryMemory: 9000 },
    })

    expect(clamped).toMatchObject({
      window: null,
      memoryBudget: 8192,
      summaryOutputBudget: 4096,
      summaryMemoryBudget: 8192,
    })
  })

  it("keeps exact S138 parity without overrides on a net 5735 window", () => {
    const baseline = {
      window: 5735,
      outputReserve: 0,
      memoryBudget: 688,
      summaryOutputBudget: 573,
      summaryMemoryBudget: 688,
      compactionThreshold: 80,
      compactionTarget: 60,
    }

    expect(
      resolveContextBudget({
        policy: "balanced",
        contextWindow: 8_192,
        workingWindow: 5_735,
        maxTokens: 2_048,
      }),
    ).toEqual(baseline)

    expect(
      resolveContextBudget({
        policy: "balanced",
        contextWindow: 8_192,
        workingWindow: 5_735,
        maxTokens: 2_048,
        overrides: undefined,
      }),
    ).toEqual(baseline)
  })
})

describe("explicit compaction threshold helpers", () => {
  it("hasExplicitCompactionThreshold requires the flag and a value", () => {
    expect(hasExplicitCompactionThreshold(80, true)).toBe(true)
    expect(hasExplicitCompactionThreshold(80, false)).toBe(false)
    expect(hasExplicitCompactionThreshold(85, false)).toBe(false)
    expect(hasExplicitCompactionThreshold(null, true)).toBe(false)
    expect(hasExplicitCompactionThreshold(undefined, true)).toBe(false)
    expect(hasExplicitCompactionThreshold(85, true)).toBe(true)
  })

  it("canonicalizes explicit=false to threshold 80", () => {
    expect(canonicalizeCompactionExplicit(85, false)).toEqual({
      threshold: 80,
      explicit: false,
    })
    expect(canonicalizeCompactionExplicit(85, true)).toEqual({
      threshold: 85,
      explicit: true,
    })
    expect(canonicalizeCompactionExplicit(80, true)).toEqual({
      threshold: 80,
      explicit: true,
    })
    expect(canonicalizeCompactionExplicit(80, false)).toEqual({
      threshold: 80,
      explicit: false,
    })
  })

  it("lets an explicit 80 win over fast and deep policies", () => {
    for (const policy of ["fast", "deep"] as const) {
      expect(
        resolveEffectiveCompaction({
          policy,
          compactionThreshold: 80,
          compactionThresholdExplicit: true,
        }),
      ).toEqual({ threshold: 80, target: 60 })
    }
  })

  it.each([
    ["fast", { threshold: 70, target: 50 }],
    ["balanced", { threshold: 80, target: 60 }],
    ["deep", { threshold: 90, target: 70 }],
  ] as const)(
    "keeps the %s policy compaction when 80 is not explicit",
    (policy, expected) => {
      expect(
        resolveEffectiveCompaction({
          policy,
          compactionThreshold: 80,
          compactionThresholdExplicit: false,
        }),
      ).toEqual(expected)
    },
  )
})
