import { Field, FieldDescription, FieldGroup, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Switch } from "@workspace/ui/components/switch"

import { resolveCompactionTarget } from "@workspace/shared/lib/compaction"

import { useTranslation } from "@/lib/hooks/use-translation"

interface CompactionSettingsCardProps {
  value: number
  policyThreshold: number
  explicit: boolean
  contextWindow: number | null
  onChange: (value: number) => void
  onExplicitChange: (explicit: boolean) => void
}

export function CompactionSettingsCard({
  value,
  policyThreshold,
  explicit,
  contextWindow,
  onChange,
  onExplicitChange,
}: CompactionSettingsCardProps) {
  const { t } = useTranslation()
  const displayedValue = explicit ? value : policyThreshold
  const target = resolveCompactionTarget(displayedValue)

  return (
    <FieldGroup className="p-1">
      <Field>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel htmlFor="compaction-threshold">
            {t("settings.compactionThreshold", { value: displayedValue })}
          </FieldLabel>
          <Switch
            checked={!explicit}
            aria-label={t("settings.compactionPolicySwitch")}
            onCheckedChange={(checked) => {
              onExplicitChange(!checked)
              if (!checked) onChange(policyThreshold)
            }}
          />
        </div>
        <Input
          id="compaction-threshold"
          type="number"
          min={50}
          max={95}
          value={displayedValue}
          disabled={!explicit}
          className="tabular-nums"
          onChange={(event) => {
            const next = Number(event.target.value)
            onChange(Number.isFinite(next) ? next : 50)
          }}
        />
        <FieldDescription>
          {t("settings.compactionThresholdHint", { target })}
        </FieldDescription>
        {contextWindow === null ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t("settings.compactionWindowMissing")}
          </p>
        ) : null}
      </Field>
    </FieldGroup>
  )
}
