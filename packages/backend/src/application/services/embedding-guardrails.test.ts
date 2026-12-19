import { describe, expect, it } from "vitest"

import {
  EMBEDDING_REINDEX_REMOTE_LIMIT,
  EMBEDDING_RETRY,
  clampEmbeddingMaxAttempts,
  clampRemoteReindexLimit,
} from "@workspace/shared/lib/embedding-guardrails"

describe("embedding guardrails shared constants", () => {
  it("exposes the exact retry and remote reindex limit defaults", () => {
    expect(EMBEDDING_RETRY).toEqual({
      minMaxAttempts: 1,
      maxMaxAttempts: 5,
      defaultMaxAttempts: 3,
      enabledDefault: true,
    })
    expect(EMBEDDING_REINDEX_REMOTE_LIMIT).toEqual({
      min: 1,
      max: 10000,
      default: 200,
    })
  })

  it("clamps max attempts to the shared bounds and keeps in-range integers", () => {
    expect(clampEmbeddingMaxAttempts(0)).toBe(1)
    expect(clampEmbeddingMaxAttempts(99)).toBe(5)
    expect(clampEmbeddingMaxAttempts(-5)).toBe(1)
    expect(clampEmbeddingMaxAttempts(1)).toBe(1)
    expect(clampEmbeddingMaxAttempts(3)).toBe(3)
    expect(clampEmbeddingMaxAttempts(5)).toBe(5)
  })

  it("clamps the remote reindex limit to the shared bounds and keeps in-range integers", () => {
    expect(clampRemoteReindexLimit(0)).toBe(1)
    expect(clampRemoteReindexLimit(999999)).toBe(10000)
    expect(clampRemoteReindexLimit(1)).toBe(1)
    expect(clampRemoteReindexLimit(200)).toBe(200)
    expect(clampRemoteReindexLimit(10000)).toBe(10000)
  })
})
