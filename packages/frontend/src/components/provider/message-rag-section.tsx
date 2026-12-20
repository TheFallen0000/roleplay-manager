import { useState } from "react"
import { RefreshCwIcon, ShieldAlertIcon } from "lucide-react"

import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"

import { formatApiError } from "@/lib/format-api-error"
import { useTranslation } from "@/lib/hooks/use-translation"

import { MessageRagReindexStatus } from "./message-rag-reindex-status"
import {
  MessageRagSettings,
  type MessageRagSettingsUpdate,
} from "./message-rag-settings"

interface MessageRagSectionProps {
  config: EmbeddingConfigDTO
  messageRag: {
    enabled: boolean
    remoteMessageLimit: number
  }
  onSettingsChange: (update: MessageRagSettingsUpdate) => void
  onReindex: () => Promise<void>
}

export function MessageRagSection({
  config,
  messageRag,
  onSettingsChange,
  onReindex,
}: MessageRagSectionProps) {
  const { t } = useTranslation()
  const [reindexing, setReindexing] = useState(false)
  const [reindexError, setReindexError] = useState<Error | null>(null)

  const status = config.messageRag.reindex.status
  const reindexInProgress = reindexing || status === "running"

  const handleReindex = async () => {
    setReindexing(true)
    setReindexError(null)
    try {
      await onReindex()
    } catch (error) {
      setReindexError(error as Error)
    } finally {
      setReindexing(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 border-t pt-3">
      <MessageRagSettings
        config={{
          ...config,
          messageRag: {
            ...config.messageRag,
            enabled: messageRag.enabled,
            remoteMessageLimit: messageRag.remoteMessageLimit,
          },
        }}
        onChange={onSettingsChange}
      />
      <MessageRagReindexStatus reindex={config.messageRag.reindex} />
      {reindexError ? (
        <Alert variant="destructive">
          <ShieldAlertIcon />
          <AlertTitle>
            {t("providers.messageRagReindexRequestFailed")}
          </AlertTitle>
          <AlertDescription>
            {formatApiError(reindexError, t("common.unknownError"))}
          </AlertDescription>
        </Alert>
      ) : null}
      {messageRag.enabled ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleReindex()}
            disabled={reindexInProgress || !config.enabled}
          >
            {reindexInProgress ? (
              <Spinner />
            ) : (
              <RefreshCwIcon className="size-3.5" />
            )}
            {reindexInProgress
              ? t("providers.messageRagReindexRunning")
              : t("providers.messageRagReindex")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
