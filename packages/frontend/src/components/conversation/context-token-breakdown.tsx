import type { PromptContextMetadataDTO } from "@workspace/shared/types/context"
import { Badge } from "@workspace/ui/components/badge"
import { cn } from "@workspace/ui/lib/utils"

import { formatTokenCount } from "@/lib/format-token-count"
import { useTranslation } from "@/lib/hooks/use-translation"

export function ContextTokenBreakdown({
  metadata,
}: {
  metadata: PromptContextMetadataDTO
}) {
  const { t, locale } = useTranslation()
  const window = metadata.contextWindow
  const percent = window
    ? Math.round((metadata.totalTokens / window) * 100)
    : null
  const threshold = metadata.compactionThreshold ?? 80
  const willCompact = percent !== null && percent >= threshold
  const format = (value: number) => formatTokenCount(value, locale)
  const toolTokens = metadata.toolTokens ?? 0
  const tokenizer = metadata.tokenizer
  const tokenizerSource = tokenizer?.source ?? "heuristic"
  const tokenizerSourceLabel =
    tokenizerSource === "exact"
      ? t("chat.previewTokensSourceExact")
      : tokenizerSource === "calibrated"
        ? t("chat.previewTokensSourceCalibrated", {
            factor: tokenizer?.calibrationFactor ?? 1,
          })
        : t("chat.previewTokensEstimated")

  const rows = [
    { label: t("chat.previewTokensSystem"), value: metadata.systemTokens },
    { label: t("chat.previewTokensMessages"), value: metadata.messageTokens },
    { label: t("chat.previewTokensTools"), value: toolTokens },
    { label: t("chat.previewTokensOutput"), value: metadata.outputReserve },
    { label: t("chat.previewTokensTotal"), value: metadata.totalTokens },
  ]

  return (
    <div className="rounded-md border bg-muted/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted-foreground">
          {t("chat.previewTokensTitle")}
        </span>
        <Badge
          variant={
            percent === null
              ? "outline"
              : percent >= 100
                ? "destructive"
                : percent >= threshold
                  ? "outline"
                  : "secondary"
          }
          className={cn(
            "tabular-nums",
            percent !== null &&
              percent >= threshold &&
              percent < 100 &&
              "border-amber-500/60 text-amber-700 dark:text-amber-400",
          )}
        >
          {percent === null ? "—" : `${percent}%`}
        </Badge>
      </div>
      {willCompact ? (
        <p className="mt-2 text-[11px] font-medium text-amber-700 dark:text-amber-400">
          {t("chat.previewCompactionAtSend")}
        </p>
      ) : null}
      <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        {rows.map((row) => (
          <div key={row.label} className="flex flex-col">
            <span className="text-muted-foreground">{row.label}</span>
            <span className="font-medium tabular-nums">{format(row.value)}</span>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">
        {window && percent !== null
          ? t("chat.previewTokensOfWindow", {
              used: format(metadata.totalTokens),
              window: format(window),
              percent,
            })
          : t("chat.previewTokensNoWindow", {
              used: format(metadata.totalTokens),
            })}
      </p>
      <p className="text-[11px] text-muted-foreground/70 tabular-nums">
        {tokenizerSourceLabel}
      </p>
    </div>
  )
}
