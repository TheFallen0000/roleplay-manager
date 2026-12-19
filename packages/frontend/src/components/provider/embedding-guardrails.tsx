import { useId } from "react"

import type {
  EmbeddingConfigDTO,
  EmbeddingRetryConfig,
} from "@workspace/shared/types/embedding"
import {
  EMBEDDING_REINDEX_REMOTE_LIMIT,
  EMBEDDING_RETRY,
  clampEmbeddingMaxAttempts,
  clampRemoteReindexLimit,
} from "@workspace/shared/lib/embedding-guardrails"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"

import { useTranslation } from "@/lib/hooks/use-translation"

export interface EmbeddingGuardrailsUpdate {
  retry: EmbeddingRetryConfig
  remoteReindexLimit: number
}

interface EmbeddingGuardrailsProps {
  config: EmbeddingConfigDTO
  onChange: (update: EmbeddingGuardrailsUpdate) => void
}

export function EmbeddingGuardrails({
  config,
  onChange,
}: EmbeddingGuardrailsProps) {
  const { t } = useTranslation()
  const retryToggleId = useId()
  const maxAttemptsId = useId()
  const remoteLimitId = useId()

  const retry = config.retry
  const remoteReindexLimit = config.remoteReindexLimit

  const emit = (
    nextRetry: EmbeddingRetryConfig,
    nextRemoteLimit: number,
  ) => {
    onChange({ retry: nextRetry, remoteReindexLimit: nextRemoteLimit })
  }

  const handleToggle = (enabled: boolean) => {
    emit({ ...retry, enabled }, remoteReindexLimit)
  }

  const handleMaxAttempts = (raw: string) => {
    if (raw.trim() === "") return
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    emit(
      { ...retry, maxAttempts: clampEmbeddingMaxAttempts(parsed) },
      remoteReindexLimit,
    )
  }

  const handleRemoteLimit = (raw: string) => {
    if (raw.trim() === "") return
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    emit(retry, clampRemoteReindexLimit(parsed))
  }

  return (
    <FieldGroup>
      <Field>
        <div className="flex items-center gap-2">
          <input
            id={retryToggleId}
            type="checkbox"
            checked={retry.enabled}
            onChange={(event) => handleToggle(event.target.checked)}
            className="size-4 rounded border border-input accent-primary"
          />
          <FieldLabel htmlFor={retryToggleId}>
            {t("providers.embeddingRetryLabel")}
          </FieldLabel>
        </div>
        <FieldDescription>
          {t("providers.embeddingRetryHint")}
        </FieldDescription>
      </Field>

      <Field>
        <FieldLabel htmlFor={maxAttemptsId}>
          {t("providers.embeddingRetryMaxAttemptsLabel")}
        </FieldLabel>
        <Input
          id={maxAttemptsId}
          type="number"
          className="tabular-nums"
          min={EMBEDDING_RETRY.minMaxAttempts}
          max={EMBEDDING_RETRY.maxMaxAttempts}
          value={retry.maxAttempts}
          onChange={(event) => handleMaxAttempts(event.target.value)}
        />
      </Field>

      <Field>
        <FieldLabel htmlFor={remoteLimitId}>
          {t("providers.embeddingRemoteReindexLimitLabel")}
        </FieldLabel>
        <Input
          id={remoteLimitId}
          type="number"
          className="tabular-nums"
          min={EMBEDDING_REINDEX_REMOTE_LIMIT.min}
          max={EMBEDDING_REINDEX_REMOTE_LIMIT.max}
          value={remoteReindexLimit}
          onChange={(event) => handleRemoteLimit(event.target.value)}
        />
        <FieldDescription>
          {t("providers.embeddingRemoteReindexLimitHint")}
        </FieldDescription>
      </Field>
    </FieldGroup>
  )
}
