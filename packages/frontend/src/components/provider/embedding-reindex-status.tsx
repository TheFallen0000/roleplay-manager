import { ShieldAlertIcon } from "lucide-react"

import type { EmbeddingReindexStateDTO } from "@workspace/shared/types/embedding"
import { Alert, AlertTitle } from "@workspace/ui/components/alert"

import { useTranslation } from "@/lib/hooks/use-translation"

interface EmbeddingReindexStatusProps {
  reindex: EmbeddingReindexStateDTO
}

export function EmbeddingReindexStatus({
  reindex,
}: EmbeddingReindexStatusProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col gap-2" data-testid="embedding-reindex-status">
      {reindex.status === "pending" ? (
        <span className="text-xs text-muted-foreground">
          {t("providers.embeddingReindexPending")}
        </span>
      ) : null}
      {reindex.status === "completed" ? (
        <span className="text-xs text-muted-foreground">
          {t("providers.embeddingReindexCompleted")}
        </span>
      ) : null}
      {reindex.status === "failed" ? (
        <Alert variant="destructive">
          <ShieldAlertIcon />
          <AlertTitle>{t("providers.embeddingReindexFailed")}</AlertTitle>
        </Alert>
      ) : null}
      {reindex.limitReached === true ? (
        <span className="text-xs text-muted-foreground">
          {t("providers.embeddingReindexLimitReached")}
        </span>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          {t("providers.embeddingReindexIndexedCount", {
            count: reindex.indexed,
          })}
        </span>
        <span>
          {t("providers.embeddingReindexFailedCount", {
            count: reindex.failed,
          })}
        </span>
        {reindex.missing !== null ? (
          <span>
            {t("providers.embeddingReindexMissingCount", {
              count: reindex.missing,
            })}
          </span>
        ) : null}
      </div>
    </div>
  )
}
