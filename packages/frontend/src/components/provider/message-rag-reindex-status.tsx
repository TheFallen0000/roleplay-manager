import { ShieldAlertIcon } from "lucide-react"

import type { MessageRagReindexStateDTO } from "@workspace/shared/types/embedding"
import { Alert, AlertTitle } from "@workspace/ui/components/alert"

import { useTranslation } from "@/lib/hooks/use-translation"

interface MessageRagReindexStatusProps {
  reindex: MessageRagReindexStateDTO
}

export function MessageRagReindexStatus({
  reindex,
}: MessageRagReindexStatusProps) {
  const { t } = useTranslation()

  return (
    <div
      aria-live="polite"
      className="flex flex-col gap-2"
      data-testid="message-rag-reindex-status"
    >
      {reindex.status === "pending" ? (
        <span className="text-xs text-muted-foreground">
          {t("providers.messageRagReindexPending")}
        </span>
      ) : null}
      {reindex.status === "running" ? (
        <span className="text-xs text-muted-foreground">
          {t("providers.messageRagReindexRunning")}
        </span>
      ) : null}
      {reindex.status === "completed" ? (
        <span className="text-xs text-muted-foreground">
          {t("providers.messageRagReindexDone")}
        </span>
      ) : null}
      {reindex.status === "failed" ? (
        <Alert variant="destructive">
          <ShieldAlertIcon />
          <AlertTitle>{t("providers.messageRagReindexFailed")}</AlertTitle>
        </Alert>
      ) : null}
      {reindex.limitReached === true ? (
        <span className="text-xs text-muted-foreground">
          {t("providers.messageRagLimitReached")}
        </span>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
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
