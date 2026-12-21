import { useEffect, useState } from "react"

import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"
import { Badge } from "@workspace/ui/components/badge"

import { getEmbeddingConfig } from "@/lib/api/embeddings"
import { useTranslation } from "@/lib/hooks/use-translation"

/**
 * Read-only summary of the global message RAG index shown inside Historia.
 * Configuration stays in the Embeddings settings screen.
 */
export function MessageRagStatusCard() {
  const { t } = useTranslation()
  const [config, setConfig] = useState<EmbeddingConfigDTO | null>(null)

  useEffect(() => {
    let active = true
    getEmbeddingConfig()
      .then((next) => {
        if (active) setConfig(next)
      })
      .catch(() => {
        if (active) setConfig(null)
      })
    return () => {
      active = false
    }
  }, [])

  if (!config) return null

  const { messageRag } = config
  const target = messageRag.reindex.target
  const model =
    target?.model ??
    (config.provider === "ollama"
      ? config.models.ollama
      : config.models.openaiCompatible) ??
    null

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-heading text-sm font-semibold">
          {t("settings.messageRagStatusCard")}
        </h4>
        <Badge variant={messageRag.enabled ? "secondary" : "outline"}>
          {t(
            messageRag.enabled
              ? "settings.messageRagStatusEnabled"
              : "settings.messageRagStatusDisabled",
          )}
        </Badge>
      </div>

      {model ? (
        <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
          <span>{t("providers.embeddingModelLabel")}</span>
          <span className="font-medium text-foreground">{model}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary">
          {t("providers.embeddingIndexed", {
            count: messageRag.status.indexedMessages,
          })}
        </Badge>
        <Badge variant="outline">
          {t("providers.embeddingPending", {
            count: messageRag.status.missingMessages,
          })}
        </Badge>
        {messageRag.status.missingMessages > 0 ? (
          <span className="text-muted-foreground">
            {t("settings.messageRagStatusMissing")}
          </span>
        ) : null}
      </div>

      {messageRag.reindex.limitReached === true ? (
        <p className="text-muted-foreground">
          {t("providers.messageRagLimitReached")}
        </p>
      ) : null}

      <a
        href="/settings/providers"
        className="w-fit underline underline-offset-4"
      >
        {t("providers.embeddingHeading")}
      </a>
    </div>
  )
}
