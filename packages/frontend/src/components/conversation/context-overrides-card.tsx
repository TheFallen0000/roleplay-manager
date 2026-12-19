import type { TranslationKey } from "@workspace/shared/i18n"
import {
  CONTEXT_OVERRIDE_LIMITS,
  type ContextOverrideSection,
} from "@workspace/shared/lib/context-policy"
import { Button } from "@workspace/ui/components/button"
import { Field, FieldGroup, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Switch } from "@workspace/ui/components/switch"

import { useTranslation } from "@/lib/hooks/use-translation"

export type ContextOverrideSectionKey = ContextOverrideSection

export type ContextSectionOverridesState = Record<
  ContextOverrideSectionKey,
  number | null
>

export type ContextOverrideResolution = {
  requested: number
  applied: number
  clipped: boolean
}

interface ContextOverridesCardProps {
  overrides: ContextSectionOverridesState
  budgets: Record<ContextOverrideSectionKey, number>
  resolutions?: Partial<
    Record<ContextOverrideSectionKey, ContextOverrideResolution>
  >
  contextWindow: number | null
  onChange: (section: ContextOverrideSectionKey, value: number | null) => void
}

const SECTIONS: ContextOverrideSectionKey[] = [
  "memory",
  "summaryOutput",
  "summaryMemory",
]

const LABEL_KEYS: Record<ContextOverrideSectionKey, TranslationKey> = {
  memory: "settings.contextOverrideMemoryLabel",
  summaryOutput: "settings.contextOverrideSummaryOutputLabel",
  summaryMemory: "settings.contextOverrideSummaryMemoryLabel",
}

const NAME_KEYS: Record<ContextOverrideSectionKey, TranslationKey> = {
  memory: "settings.contextOverrideMemoryName",
  summaryOutput: "settings.contextOverrideSummaryOutputName",
  summaryMemory: "settings.contextOverrideSummaryMemoryName",
}

const POLICY_SWITCH_KEYS: Record<ContextOverrideSectionKey, TranslationKey> = {
  memory: "settings.contextOverrideUsePolicyMemory",
  summaryOutput: "settings.contextOverrideUsePolicySummaryOutput",
  summaryMemory: "settings.contextOverrideUsePolicySummaryMemory",
}

const RESET_KEYS: Record<ContextOverrideSectionKey, TranslationKey> = {
  memory: "settings.contextOverrideResetMemory",
  summaryOutput: "settings.contextOverrideResetSummaryOutput",
  summaryMemory: "settings.contextOverrideResetSummaryMemory",
}

export function ContextOverridesCard({
  overrides,
  budgets,
  resolutions,
  contextWindow,
  onChange,
}: ContextOverridesCardProps) {
  const { t } = useTranslation()

  const warnings: string[] = []
  if (
    contextWindow === null &&
    SECTIONS.some((section) => overrides[section] !== null)
  ) {
    warnings.push(t("settings.contextOverrideWindowUnknown"))
  }
  for (const section of SECTIONS) {
    const resolution = resolutions?.[section]
    if (resolution?.clipped) {
      warnings.push(
        t("settings.contextOverrideClipped", {
          section: t(NAME_KEYS[section]),
          applied: resolution.applied,
          requested: resolution.requested,
        }),
      )
    }
  }

  return (
    <FieldGroup className="p-1">
      <div>
        <p className="text-sm font-medium">
          {t("settings.contextOverridesTitle")}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("settings.contextOverridesDescription")}
        </p>
      </div>

      {SECTIONS.map((section) => {
        const override = overrides[section]
        const isPolicy = override === null
        const range = CONTEXT_OVERRIDE_LIMITS[section]
        const displayValue = String(
          isPolicy ? budgets[section] : (override as number),
        )
        const parsed = Number(displayValue)
        const invalid =
          !isPolicy &&
          (displayValue.trim() === "" ||
            !Number.isFinite(parsed) ||
            !Number.isInteger(parsed) ||
            parsed < range.min ||
            parsed > range.max)
        const inputId = `context-override-${section}`
        const errorId = `${inputId}-error`

        return (
          <Field key={section}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FieldLabel htmlFor={inputId}>
                {t(LABEL_KEYS[section])}
              </FieldLabel>
              <div className="flex items-center gap-2">
                <Switch
                  checked={isPolicy}
                  onCheckedChange={(checked) => {
                    if (checked) {
                      onChange(section, null)
                      return
                    }
                    onChange(section, budgets[section])
                  }}
                  aria-label={t(POLICY_SWITCH_KEYS[section])}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onChange(section, null)}
                >
                  {t(RESET_KEYS[section])}
                </Button>
              </div>
            </div>
            <Input
              id={inputId}
              type="number"
              min={range.min}
              max={range.max}
              step={1}
              inputMode="numeric"
              className="tabular-nums"
              value={displayValue}
              disabled={isPolicy}
              aria-invalid={invalid ? "true" : undefined}
              aria-describedby={invalid ? errorId : undefined}
              onChange={(event) => {
                const raw = event.target.value
                if (raw.trim() === "") {
                  onChange(section, 0)
                  return
                }
                const next = Number(raw)
                onChange(section, Number.isFinite(next) ? next : 0)
              }}
            />
            {invalid ? (
              <p id={errorId} role="alert" className="text-xs text-destructive">
                {t("settings.contextOverrideRangeError", {
                  min: range.min,
                  max: range.max,
                })}
              </p>
            ) : null}
          </Field>
        )
      })}

      {warnings.length > 0 ? (
        <div
          role="status"
          aria-live="polite"
          className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300"
        >
          {warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}
    </FieldGroup>
  )
}
