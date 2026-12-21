import { useId } from "react"
import { ShieldAlertIcon } from "lucide-react"

import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"
import {
  MESSAGE_RAG_REMOTE_LIMIT,
  clampMessageRagRemoteLimit,
} from "@workspace/shared/lib/message-rag"
import { Alert, AlertDescription } from "@workspace/ui/components/alert"
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"

import { useTranslation } from "@/lib/hooks/use-translation"

export interface MessageRagSettingsUpdate {
  messageRag: {
    enabled: boolean
    remoteMessageLimit: number
  }
}

interface MessageRagSettingsProps {
  config: EmbeddingConfigDTO
  onChange: (update: MessageRagSettingsUpdate) => void
}

export function MessageRagSettings({
  config,
  onChange,
}: MessageRagSettingsProps) {
  const { t } = useTranslation()
  const toggleId = useId()
  const remoteLimitId = useId()

  const { enabled, remoteMessageLimit } = config.messageRag

  const emit = (nextEnabled: boolean, nextRemoteLimit: number) => {
    onChange({
      messageRag: {
        enabled: nextEnabled,
        remoteMessageLimit: nextRemoteLimit,
      },
    })
  }

  const handleRemoteLimit = (raw: string) => {
    if (raw.trim() === "") return
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    emit(enabled, clampMessageRagRemoteLimit(parsed))
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-heading text-sm font-semibold">
        {t("providers.messageRagHeading")}
      </h3>
      <p className="text-xs text-muted-foreground">
        {t("providers.messageRagDescription")}
      </p>
      <FieldGroup>
        <Field>
          <div className="flex items-center gap-2">
            <input
              id={toggleId}
              type="checkbox"
              checked={enabled}
              onChange={(event) => emit(event.target.checked, remoteMessageLimit)}
              className="size-4 rounded border border-input accent-primary"
            />
            <FieldLabel htmlFor={toggleId}>
              {t("providers.messageRagToggle")}
            </FieldLabel>
          </div>
        </Field>

        <Field>
          <FieldLabel htmlFor={remoteLimitId}>
            {t("providers.messageRagRemoteLimit")}
          </FieldLabel>
          <Input
            id={remoteLimitId}
            type="number"
            className="tabular-nums"
            min={MESSAGE_RAG_REMOTE_LIMIT.min}
            max={MESSAGE_RAG_REMOTE_LIMIT.max}
            value={remoteMessageLimit}
            onChange={(event) => handleRemoteLimit(event.target.value)}
          />
        </Field>
      </FieldGroup>

      {enabled && config.targetLocality === "remote" ? (
        <Alert>
          <ShieldAlertIcon />
          <AlertDescription>
            {t("providers.messageRagPrivacyWarning")}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  )
}
