import { SparklesIcon } from "lucide-react"

import { Badge } from "@workspace/ui/components/badge"

import { useTranslation } from "@/lib/hooks/use-translation"

interface EmbeddingSettingsHeaderProps {
  enabled: boolean | undefined
}

export function EmbeddingSettingsHeader({
  enabled,
}: EmbeddingSettingsHeaderProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-wrap items-start justify-between gap-3 p-4">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary"
        >
          <SparklesIcon className="size-5" />
        </span>
        <div className="flex flex-col gap-0.5">
          <h2 className="font-heading text-base font-bold">
            {t("providers.embeddingHeading")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("providers.embeddingDescription")}
          </p>
        </div>
      </div>
      <Badge variant={enabled ? "secondary" : "outline"}>
        {t(
          enabled
            ? "providers.embeddingEnabled"
            : "providers.embeddingDisabled",
        )}
      </Badge>
    </div>
  )
}
