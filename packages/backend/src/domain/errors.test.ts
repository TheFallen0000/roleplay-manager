import { describe, expect, it } from "vitest"

import {
  DomainError,
  EmbeddingProviderError,
  RemoteReindexConfirmationRequiredError,
} from "./errors"

describe("embedding domain errors", () => {
  it("exposes kind and httpStatus on EmbeddingProviderError", () => {
    const transient = new EmbeddingProviderError("transient", "rate limited", 429)
    expect(transient).toBeInstanceOf(DomainError)
    expect(transient).toBeInstanceOf(EmbeddingProviderError)
    expect(transient.kind).toBe("transient")
    expect(transient.httpStatus).toBe(429)

    const withoutStatus = new EmbeddingProviderError("transient", "timeout")
    expect(withoutStatus.httpStatus).toBeNull()

    const invalid = new EmbeddingProviderError(
      "invalid-response",
      "malformed body",
    )
    expect(invalid.kind).toBe("invalid-response")
    expect(invalid.httpStatus).toBeNull()

    const permanent = new EmbeddingProviderError("permanent", "bad request", 400)
    expect(permanent.kind).toBe("permanent")
    expect(permanent.httpStatus).toBe(400)
  })

  it("builds RemoteReindexConfirmationRequiredError as a 409 with pendingMemories details", () => {
    const error = new RemoteReindexConfirmationRequiredError(7)

    expect(error).toBeInstanceOf(DomainError)
    expect(error.code).toBe("REMOTE_REINDEX_CONFIRMATION_REQUIRED")
    expect(error.statusCode).toBe(409)
    expect(error.message).toBe(
      "Switching to a remote embedding target requires confirmation.",
    )
    expect(error.pendingMemories).toBe(7)
    expect(error.details).toEqual({ pendingMemories: 7 })
  })

  it("keeps details optional and undefined on existing DomainError instances", () => {
    const error = new DomainError("OLD_ERROR", "legacy")
    expect(error.details).toBeUndefined()
  })
})
