import { useCallback, useEffect, useState } from "react"

import type { EmbeddingReindexStatus } from "@workspace/shared/types/embedding"

/** Delay between reindex status polls. */
export const EMBEDDING_REINDEX_POLL_INTERVAL_MS = 2000
/** Upper bound for one polling chain; a poll at the boundary still runs. */
export const EMBEDDING_REINDEX_POLL_CAP_MS = 4 * 60 * 1000

interface UseEmbeddingReindexPollingOptions {
  status: EmbeddingReindexStatus | undefined
  /** Resolves `false` when the refresh failed and polling must stop. */
  refresh: () => Promise<boolean>
}

interface UseEmbeddingReindexPollingResult {
  /** Restarts the chain with a fresh budget, e.g. after a manual reindex. */
  restart: () => void
}

/**
 * Polls the embedding config while a reindex is pending or running. A recursive
 * `setTimeout` chain replaces `setInterval` so a slow fetch never overlaps the
 * next poll, and the chain keeps running even when the status does not change.
 */
export function useEmbeddingReindexPolling({
  status,
  refresh,
}: UseEmbeddingReindexPollingOptions): UseEmbeddingReindexPollingResult {
  const [epoch, setEpoch] = useState(0)
  const isActive = status === "pending" || status === "running"

  useEffect(() => {
    if (!isActive) return

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let elapsed = 0

    async function poll() {
      const ok = await refresh()
      if (cancelled || !ok) return
      schedule()
    }

    function schedule() {
      if (cancelled) return
      elapsed += EMBEDDING_REINDEX_POLL_INTERVAL_MS
      if (elapsed > EMBEDDING_REINDEX_POLL_CAP_MS) return
      timer = setTimeout(() => {
        timer = undefined
        void poll()
      }, EMBEDDING_REINDEX_POLL_INTERVAL_MS)
    }

    schedule()

    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [epoch, isActive, refresh])

  const restart = useCallback(() => setEpoch((value) => value + 1), [])

  return { restart }
}
