import { useCallback, useEffect, useState } from "react"
import {
  KeyRoundIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react"

import type {
  ConfigureEmbeddingInput,
  EmbeddingConfigDTO,
  EmbeddingModelsDTO,
  EmbeddingRetryConfig,
} from "@workspace/shared/types/embedding"
import type { ProviderId } from "@workspace/shared/types/provider"
import {
  EMBEDDING_REINDEX_REMOTE_LIMIT,
  EMBEDDING_RETRY,
} from "@workspace/shared/lib/embedding-guardrails"
import { MESSAGE_RAG_REMOTE_LIMIT } from "@workspace/shared/lib/message-rag"
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Card } from "@workspace/ui/components/card"
import { Spinner } from "@workspace/ui/components/spinner"

import { ApiClientError } from "@/lib/api/client"
import {
  getEmbeddingConfig,
  reindexMemoryEmbeddings,
  reindexMessageRag,
  setEmbeddingConfig,
} from "@/lib/api/embeddings"
import { formatApiError } from "@/lib/format-api-error"
import { useTranslation } from "@/lib/hooks/use-translation"

import {
  EmbeddingGuardrails,
  type EmbeddingGuardrailsUpdate,
} from "./embedding-guardrails"
import { EmbeddingReindexStatus } from "./embedding-reindex-status"
import { EmbeddingRemoteConfirmDialog } from "./embedding-remote-confirm-dialog"
import { EmbeddingSettingsHeader } from "./embedding-settings-header"
import { EmbeddingTargetFields } from "./embedding-target-fields"
import { MessageRagConfirmDialog } from "./message-rag-confirm-dialog"
import { MessageRagSection } from "./message-rag-section"
import { useEmbeddingReindexPolling } from "./use-embedding-reindex-polling"
import { useMessageRagPolling } from "./use-message-rag-polling"

export function EmbeddingSettings() {
  const { t } = useTranslation()

  const [config, setConfig] = useState<EmbeddingConfigDTO | null>(null)
  const [provider, setProvider] = useState<ProviderId | null>(null)
  const [models, setModels] = useState<EmbeddingModelsDTO>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<Error | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<Error | null>(null)
  const [reindexing, setReindexing] = useState(false)
  const [reindexError, setReindexError] = useState<Error | null>(null)
  const [reindexDone, setReindexDone] = useState(false)
  const [retry, setRetry] = useState<EmbeddingRetryConfig>({
    enabled: EMBEDDING_RETRY.enabledDefault,
    maxAttempts: EMBEDDING_RETRY.defaultMaxAttempts,
  })
  const [remoteReindexLimit, setRemoteReindexLimit] = useState<number>(
    EMBEDDING_REINDEX_REMOTE_LIMIT.default,
  )
  const [messageRag, setMessageRag] = useState<{
    enabled: boolean
    remoteMessageLimit: number
  }>({
    enabled: false,
    remoteMessageLimit: MESSAGE_RAG_REMOTE_LIMIT.default,
  })
  const [pendingRemoteConfirm, setPendingRemoteConfirm] = useState<{
    input: ConfigureEmbeddingInput
    pendingMemories: number
  } | null>(null)
  const [pendingMessageRagConfirm, setPendingMessageRagConfirm] = useState<{
    input: ConfigureEmbeddingInput
    pendingMessages: number
  } | null>(null)

  const applyConfig = useCallback((next: EmbeddingConfigDTO) => {
    setConfig(next)
    setProvider(next.provider)
    setModels(next.models)
    setRetry(next.retry)
    setRemoteReindexLimit(next.remoteReindexLimit)
    setMessageRag({
      enabled: next.messageRag.enabled,
      remoteMessageLimit: next.messageRag.remoteMessageLimit,
    })
  }, [])

  const loadConfig = useCallback(async () => {
    setLoading(true)
    try {
      applyConfig(await getEmbeddingConfig())
      setLoadError(null)
    } catch (error) {
      setLoadError(error as Error)
    } finally {
      setLoading(false)
    }
  }, [applyConfig])

  const refreshConfig = useCallback(async (): Promise<boolean> => {
    try {
      applyConfig(await getEmbeddingConfig())
      setLoadError(null)
      return true
    } catch (error) {
      setLoadError(error as Error)
      return false
    }
  }, [applyConfig])

  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        const next = await getEmbeddingConfig()
        if (!active) return
        applyConfig(next)
        setLoadError(null)
      } catch (error) {
        if (active) setLoadError(error as Error)
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [applyConfig])

  const reindexStatus = config?.reindex.status
  const { restart: restartReindexPolling } = useEmbeddingReindexPolling({
    status: reindexStatus,
    refresh: refreshConfig,
  })
  const { restart: restartMessageRagPolling } = useMessageRagPolling({
    status: config?.messageRag.reindex.status,
    refresh: refreshConfig,
  })
  const reindexInProgress = reindexing || reindexStatus === "running"

  const handleProviderChange = (next: ProviderId | null) => {
    setSaveError(null)
    setProvider(next)
  }

  const handleModelChange = (
    slot: keyof EmbeddingModelsDTO,
    value: string,
  ) => {
    setModels((current) => ({ ...current, [slot]: value }))
    setSaveError(null)
  }

  const handleMessageRagChange = (update: {
    messageRag: { enabled: boolean; remoteMessageLimit: number }
  }) => {
    setMessageRag(update.messageRag)
    setSaveError(null)
  }

  const handleGuardrailsChange = (update: EmbeddingGuardrailsUpdate) => {
    setRetry(update.retry)
    setRemoteReindexLimit(update.remoteReindexLimit)
    setSaveError(null)
  }

  const buildInput = (confirmRemoteReindex = false): ConfigureEmbeddingInput => ({
    provider,
    providerInstanceId:
      provider === "openai-compatible"
        ? (config?.providerInstanceId ?? null)
        : null,
    models,
    retry,
    remoteReindexLimit,
    messageRag: {
      enabled: messageRag.enabled,
      remoteMessageLimit: messageRag.remoteMessageLimit,
    },
    ...(confirmRemoteReindex ? { confirmRemoteReindex: true } : {}),
  })

  const saveConfig = async (input: ConfigureEmbeddingInput) => {
    setSaving(true)
    setSaveError(null)
    try {
      const updated = await setEmbeddingConfig(input)
      applyConfig(updated)
      setPendingRemoteConfirm(null)
      setPendingMessageRagConfirm(null)
    } catch (error) {
      if (
        error instanceof ApiClientError &&
        error.code === "REMOTE_REINDEX_CONFIRMATION_REQUIRED"
      ) {
        const pendingMemories = error.details?.pendingMemories
        setPendingMessageRagConfirm(null)
        setPendingRemoteConfirm({
          input,
          pendingMemories:
            typeof pendingMemories === "number" ? pendingMemories : 0,
        })
      } else if (
        error instanceof ApiClientError &&
        error.code === "REMOTE_MESSAGE_RAG_CONFIRMATION_REQUIRED"
      ) {
        const pendingMessages = error.details?.pendingMessages
        setPendingRemoteConfirm(null)
        setPendingMessageRagConfirm({
          input,
          pendingMessages:
            typeof pendingMessages === "number" ? pendingMessages : 0,
        })
      } else {
        setPendingRemoteConfirm(null)
        setPendingMessageRagConfirm(null)
        setSaveError(error as Error)
      }
    } finally {
      setSaving(false)
    }
  }

  const handleSave = async () => {
    await saveConfig(buildInput())
  }

  const handleConfirmRemote = async () => {
    if (!pendingRemoteConfirm) return
    await saveConfig({
      ...pendingRemoteConfirm.input,
      confirmRemoteReindex: true,
    })
  }

  const handleConfirmRemoteMessageRag = async () => {
    if (!pendingMessageRagConfirm) return
    await saveConfig({
      ...pendingMessageRagConfirm.input,
      messageRag: {
        ...pendingMessageRagConfirm.input.messageRag,
        confirmRemoteMessageRag: true,
      },
    })
  }

  const handleReindex = async () => {
    setReindexing(true)
    setReindexError(null)
    setReindexDone(false)
    try {
      await reindexMemoryEmbeddings()
      await refreshConfig()
      restartReindexPolling()
      setReindexDone(true)
    } catch (error) {
      setReindexError(error as Error)
    } finally {
      setReindexing(false)
    }
  }

  const handleMessageRagReindex = async () => {
    await reindexMessageRag()
    await refreshConfig()
    restartMessageRagPolling()
  }

  const isRemote = config?.targetLocality === "remote"

  return (
    <Card className="gap-0 py-0">
      <EmbeddingSettingsHeader enabled={config?.enabled} />

      <div className="flex flex-col gap-4 border-t p-4">
        {loading ? (
          <div className="flex items-center justify-center p-6">
            <Spinner aria-label={t("common.loading")} />
          </div>
        ) : loadError ? (
          <Alert variant="destructive">
            <ShieldAlertIcon />
            <AlertTitle>{t("providers.embeddingLoadFailed")}</AlertTitle>
            <AlertDescription>
              {formatApiError(loadError, t("common.unknownError"))}
            </AlertDescription>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadConfig()}
            >
              {t("common.retry")}
            </Button>
          </Alert>
        ) : (
          <>
            <EmbeddingTargetFields
              provider={provider}
              models={models}
              onProviderChange={handleProviderChange}
              onModelChange={handleModelChange}
            />

            {config ? (
              <EmbeddingGuardrails
                config={{ ...config, retry, remoteReindexLimit }}
                onChange={handleGuardrailsChange}
              />
            ) : null}

            {config ? (
              <MessageRagSection
                config={config}
                messageRag={messageRag}
                onSettingsChange={handleMessageRagChange}
                onReindex={handleMessageRagReindex}
              />
            ) : null}

            {isRemote ? (
              <Alert>
                <ShieldAlertIcon />
                <AlertTitle>
                  {t("providers.embeddingPrivacyWarning")}
                </AlertTitle>
                {config?.hasApiKey ? (
                  <AlertDescription>
                    <span className="inline-flex items-center gap-1.5">
                      <KeyRoundIcon className="size-3.5" aria-hidden />
                      {t("providers.apiKeyLabel")}
                    </span>
                  </AlertDescription>
                ) : null}
              </Alert>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                {t("providers.embeddingIndexed", {
                  count: config?.status.indexed ?? 0,
                })}
              </Badge>
              <Badge variant="outline">
                {t("providers.embeddingPending", {
                  count: config?.status.missing ?? 0,
                })}
              </Badge>
              {reindexDone ? (
                <span className="text-xs text-muted-foreground">
                  {t("providers.embeddingReindexDone")}
                </span>
              ) : null}
            </div>

            {config ? (
              <EmbeddingReindexStatus reindex={config.reindex} />
            ) : null}

            {saveError ? (
              <Alert variant="destructive">
                <ShieldAlertIcon />
                <AlertTitle>{t("providers.embeddingSaveFailed")}</AlertTitle>
                <AlertDescription>
                  {formatApiError(saveError, t("common.unknownError"))}
                </AlertDescription>
              </Alert>
            ) : null}

            {reindexError ? (
              <Alert variant="destructive">
                <ShieldAlertIcon />
                <AlertTitle>
                  {t("providers.embeddingReindexRequestFailed")}
                </AlertTitle>
                <AlertDescription>
                  {formatApiError(reindexError, t("common.unknownError"))}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleReindex()}
                disabled={reindexInProgress || !config?.enabled}
              >
                {reindexInProgress ? (
                  <Spinner />
                ) : (
                  <RefreshCwIcon className="size-3.5" />
                )}
                {reindexInProgress
                  ? t("providers.embeddingReindexRunning")
                  : t("providers.embeddingReindex")}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void handleSave()}
                disabled={saving}
              >
                {saving ? <Spinner /> : null}
                {t("common.save")}
              </Button>
            </div>
          </>
        )}
      </div>

      <EmbeddingRemoteConfirmDialog
        open={pendingRemoteConfirm !== null}
        pendingMemories={pendingRemoteConfirm?.pendingMemories ?? 0}
        confirming={saving}
        onConfirm={() => void handleConfirmRemote()}
        onCancel={() => setPendingRemoteConfirm(null)}
      />

      <MessageRagConfirmDialog
        open={pendingMessageRagConfirm !== null}
        pendingMessages={pendingMessageRagConfirm?.pendingMessages ?? 0}
        confirming={saving}
        onConfirm={() => void handleConfirmRemoteMessageRag()}
        onCancel={() => setPendingMessageRagConfirm(null)}
      />
    </Card>
  )
}
