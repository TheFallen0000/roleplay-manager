import { describe, expect, it } from "vitest"

import {
  EmbeddingUnavailableError,
  EmbeddingProviderError,
} from "../../../domain/errors"
import { isRetryableEmbeddingError } from "./embedding-retry"

describe("isRetryableEmbeddingError", () => {
  it("retries transient embedding errors with or without an HTTP status", () => {
    expect(
      isRetryableEmbeddingError(
        new EmbeddingProviderError("transient", "rate limited", 429),
      ),
    ).toBe(true)
    expect(
      isRetryableEmbeddingError(
        new EmbeddingProviderError("transient", "timeout"),
      ),
    ).toBe(true)
  })

  it("does not retry invalid-response or permanent embedding errors", () => {
    expect(
      isRetryableEmbeddingError(
        new EmbeddingProviderError("invalid-response", "bad body"),
      ),
    ).toBe(false)
    expect(
      isRetryableEmbeddingError(
        new EmbeddingProviderError("permanent", "bad request", 400),
      ),
    ).toBe(false)
  })

  it("does not retry unavailable or unknown errors, even with string matches", () => {
    expect(
      isRetryableEmbeddingError(new EmbeddingUnavailableError()),
    ).toBe(false)
    expect(
      isRetryableEmbeddingError(new Error("transient 429 timeout")),
    ).toBe(false)
    expect(
      isRetryableEmbeddingError({ kind: "transient", httpStatus: 503 }),
    ).toBe(false)
    expect(isRetryableEmbeddingError(null)).toBe(false)
  })
})
