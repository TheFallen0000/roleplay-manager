import { useCallback, useEffect, useState } from "react"

import type { MessageRagReindexStateDTO } from "@workspace/shared/types/embedding"

const MESSAGE_RAG_POLL_INTERVAL_MS = 3000
/** Upper bound for one polling chain; a poll at the boundary still runs. */
const MESSAGE_RAG_POLL_CAP_MS = 4 * 60 * 1000

interface UseMessageRagPollingOptions {
  status: MessageRagReindexStateDTO["status"] | undefined
  /** Resolves `false` when the refresh failed and polling must stop. */
  refresh: () => Promise<boolean>
}

interface UseMessageRagPollingResult {
  /** Restarts the chain with a fresh budget, e.g. after a manual reindex. */
  restart: () => void
}

/**
 * Polls the message RAG reindex state while a run is pending or running. The
 * recursive timeout stays within the same 4-minute polling cap as the sibling
 * embedding reindex hook.
 */
export function useMessageRagPolling({
  status,
  refresh,
}: UseMessageRagPollingOptions): UseMessageRagPollingResult {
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
      elapsed += MESSAGE_RAG_POLL_INTERVAL_MS
      if (elapsed > MESSAGE_RAG_POLL_CAP_MS) return
      timer = setTimeout(() => {
        timer = undefined
        void poll()
      }, MESSAGE_RAG_POLL_INTERVAL_MS)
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
