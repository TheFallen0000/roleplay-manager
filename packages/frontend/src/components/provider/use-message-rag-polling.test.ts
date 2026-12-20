import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { MessageRagReindexStateDTO } from "@workspace/shared/types/embedding"

import { useMessageRagPolling } from "./use-message-rag-polling"

type Status = MessageRagReindexStateDTO["status"]

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe("useMessageRagPolling", () => {
  it.each(["pending", "running"] as const)(
    "polls while the message RAG reindex is %s",
    async (status) => {
      vi.useFakeTimers()
      const refresh = vi.fn().mockResolvedValue(true)

      renderHook(() => useMessageRagPolling({ status, refresh }))

      await advance(3000)
      expect(refresh).toHaveBeenCalledTimes(1)
      await advance(3000)
      expect(refresh).toHaveBeenCalledTimes(2)
    },
  )

  it.each(["idle", "completed", "failed", undefined] as const)(
    "does not poll when the message RAG status is %s",
    async (status: Status | undefined) => {
      vi.useFakeTimers()
      const refresh = vi.fn().mockResolvedValue(true)

      renderHook(() => useMessageRagPolling({ status, refresh }))

      await advance(30_000)
      expect(refresh).not.toHaveBeenCalled()
    },
  )

  it("stops polling when refresh fails and restarts with a fresh budget", async () => {
    vi.useFakeTimers()
    const refresh = vi.fn().mockResolvedValue(false)
    const { result } = renderHook(() =>
      useMessageRagPolling({ status: "pending", refresh }),
    )

    await advance(3000)
    expect(refresh).toHaveBeenCalledTimes(1)

    await advance(30_000)
    expect(refresh).toHaveBeenCalledTimes(1)

    act(() => result.current.restart())
    await advance(3000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it("stops polling once the status becomes terminal", async () => {
    vi.useFakeTimers()
    const refresh = vi.fn().mockResolvedValue(true)
    const { rerender } = renderHook(
      ({ status }: { status: Status }) =>
        useMessageRagPolling({ status, refresh }),
      { initialProps: { status: "pending" as Status } },
    )

    await advance(3000)
    expect(refresh).toHaveBeenCalledTimes(1)

    rerender({ status: "completed" })
    await advance(30_000)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it("clears its timer on unmount", async () => {
    vi.useFakeTimers()
    const refresh = vi.fn().mockResolvedValue(true)
    const { unmount } = renderHook(() =>
      useMessageRagPolling({ status: "running", refresh }),
    )

    await advance(3000)
    expect(refresh).toHaveBeenCalledTimes(1)

    unmount()
    await advance(30_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
