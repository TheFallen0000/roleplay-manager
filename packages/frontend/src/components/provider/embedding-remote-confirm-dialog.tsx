import { useEffect, useId, useRef } from "react"

import { Button } from "@workspace/ui/components/button"

import { useTranslation } from "@/lib/hooks/use-translation"

interface EmbeddingRemoteConfirmDialogProps {
  open: boolean
  pendingMemories: number
  confirming?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function EmbeddingRemoteConfirmDialog({
  open,
  pendingMemories,
  confirming = false,
  onConfirm,
  onCancel,
}: EmbeddingRemoteConfirmDialogProps) {
  const { t } = useTranslation()
  const titleId = useId()
  const descriptionId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    dialogRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel()
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [open, onCancel])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="grid w-full max-w-md gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-lg outline-none"
      >
        <h2 id={titleId} className="font-heading text-base font-bold">
          {t("providers.embeddingRemoteConfirmTitle")}
        </h2>
        <p id={descriptionId} className="text-muted-foreground">
          {t("providers.embeddingRemoteConfirmDescription", {
            count: pendingMemories,
          })}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onCancel}
            disabled={confirming}
          >
            {t("providers.embeddingRemoteConfirmCancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onConfirm}
            disabled={confirming}
          >
            {t("providers.embeddingRemoteConfirmAction")}
          </Button>
        </div>
      </div>
    </div>
  )
}
