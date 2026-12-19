import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const embeddingsCreateMock = vi.hoisted(() => vi.fn())

const sdkErrors = vi.hoisted(() => {
  class FakeSdkError extends Error {
    status?: number
    constructor(message = "sdk failure", status?: number) {
      super(message)
      this.name = new.target.name
      this.status = status
    }
  }
  class RateLimitError extends FakeSdkError {
    constructor(status = 429) {
      super("rate limit", status)
    }
  }
  class APIConnectionError extends FakeSdkError {
    constructor() {
      super("connection failed")
    }
  }
  class APIConnectionTimeoutError extends FakeSdkError {
    constructor() {
      super("connection timed out")
    }
  }
  class InternalServerError extends FakeSdkError {
    constructor(status = 500) {
      super("internal server error", status)
    }
  }
  class BadRequestError extends FakeSdkError {
    constructor(status = 400) {
      super("bad request", status)
    }
  }
  class AuthenticationError extends FakeSdkError {
    constructor(status = 401) {
      super("authentication failed", status)
    }
  }
  class PermissionDeniedError extends FakeSdkError {
    constructor(status = 403) {
      super("permission denied", status)
    }
  }
  class NotFoundError extends FakeSdkError {
    constructor(status = 404) {
      super("not found", status)
    }
  }
  return {
    RateLimitError,
    APIConnectionError,
    APIConnectionTimeoutError,
    InternalServerError,
    BadRequestError,
    AuthenticationError,
    PermissionDeniedError,
    NotFoundError,
  }
})

vi.mock("openai", () => {
  class FakeOpenAI {
    static RateLimitError = sdkErrors.RateLimitError
    static APIConnectionError = sdkErrors.APIConnectionError
    static APIConnectionTimeoutError = sdkErrors.APIConnectionTimeoutError
    static InternalServerError = sdkErrors.InternalServerError
    static BadRequestError = sdkErrors.BadRequestError
    static AuthenticationError = sdkErrors.AuthenticationError
    static PermissionDeniedError = sdkErrors.PermissionDeniedError
    static NotFoundError = sdkErrors.NotFoundError
    embeddings = {
      create: (...args: unknown[]) => embeddingsCreateMock(...args),
    }
    chat = {
      completions: {
        create: vi.fn(),
      },
    }
  }
  return {
    default: FakeOpenAI,
    RateLimitError: sdkErrors.RateLimitError,
    APIConnectionError: sdkErrors.APIConnectionError,
    APIConnectionTimeoutError: sdkErrors.APIConnectionTimeoutError,
    InternalServerError: sdkErrors.InternalServerError,
    BadRequestError: sdkErrors.BadRequestError,
    AuthenticationError: sdkErrors.AuthenticationError,
    PermissionDeniedError: sdkErrors.PermissionDeniedError,
    NotFoundError: sdkErrors.NotFoundError,
  }
})

import type { Logger } from "../../../../domain/ports/logger.port"
import { OpenAICompatibleAdapter } from "./openai-compatible.adapter"

const silentLogger: Logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(function (this: Logger) {
    return this
  }),
}

const buildAdapter = (): OpenAICompatibleAdapter =>
  new OpenAICompatibleAdapter({
    baseUrl: "http://localhost:1234/v1",
    apiKey: null,
    timeoutMs: 1000,
    streamingTimeoutMs: 1000,
    logger: silentLogger,
  })

const expectEmbeddingError = async (
  promise: Promise<unknown>,
): Promise<{ kind: string; httpStatus: number | null }> => {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeDefined()
  const errors = (await import("../../../../domain/errors")) as unknown as {
    EmbeddingProviderError?: new (...args: never[]) => Error
  }
  if (!errors.EmbeddingProviderError) {
    throw new Error(
      "EmbeddingProviderError is not exported from domain/errors",
    )
  }
  expect(caught).toBeInstanceOf(errors.EmbeddingProviderError)
  return caught as { kind: string; httpStatus: number | null }
}

const coarseLength = (vector: readonly number[]): number =>
  Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))

describe("OpenAICompatibleAdapter - embeddings", () => {
  beforeEach(() => {
    embeddingsCreateMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("calls embeddings.create and maps data[].embedding to L2 vectors", async () => {
    embeddingsCreateMock.mockResolvedValue({
      data: [{ embedding: [3, 4] }, { embedding: [0, 5] }],
      model: "text-embedding-3-small",
    })

    const result = await buildAdapter().embed({
      texts: ["El dragón", "El wyrm"],
      model: "text-embedding-3-small",
    })

    expect(embeddingsCreateMock).toHaveBeenCalledTimes(1)
    expect(embeddingsCreateMock).toHaveBeenCalledWith({
      model: "text-embedding-3-small",
      input: ["El dragón", "El wyrm"],
    })

    expect(result.model).toBe("text-embedding-3-small")
    expect(result.dimension).toBe(2)
    expect(result.vectors).toHaveLength(2)
    for (const vector of result.vectors) {
      expect(coarseLength(vector)).toBeCloseTo(1, 6)
    }
    expect(result.vectors[0][0]).toBeCloseTo(0.6, 6)
    expect(result.vectors[0][1]).toBeCloseTo(0.8, 6)
  })

  it.each([
    ["RateLimitError", () => new sdkErrors.RateLimitError(429), "transient", 429],
    [
      "APIConnectionError",
      () => new sdkErrors.APIConnectionError(),
      "transient",
      null,
    ],
    [
      "APIConnectionTimeoutError",
      () => new sdkErrors.APIConnectionTimeoutError(),
      "transient",
      null,
    ],
    [
      "InternalServerError",
      () => new sdkErrors.InternalServerError(503),
      "transient",
      503,
    ],
    [
      "BadRequestError",
      () => new sdkErrors.BadRequestError(400),
      "permanent",
      400,
    ],
    [
      "AuthenticationError",
      () => new sdkErrors.AuthenticationError(401),
      "permanent",
      401,
    ],
    [
      "PermissionDeniedError",
      () => new sdkErrors.PermissionDeniedError(403),
      "permanent",
      403,
    ],
    [
      "NotFoundError",
      () => new sdkErrors.NotFoundError(404),
      "permanent",
      404,
    ],
  ])(
    "translates %s into the expected embedding error",
    async (_name, makeError, kind, httpStatus) => {
      embeddingsCreateMock.mockRejectedValue(makeError())

      const error = await expectEmbeddingError(
        buildAdapter().embed({ texts: ["hola"], model: "text-embedding-3-small" }),
      )

      expect(error).toMatchObject({ kind, httpStatus })
    },
  )

  it("translates mismatched vectors into an invalid-response error", async () => {
    embeddingsCreateMock.mockResolvedValue({
      data: [{ embedding: [3, 4] }],
      model: "text-embedding-3-small",
    })

    const error = await expectEmbeddingError(
      buildAdapter().embed({
        texts: ["uno", "dos"],
        model: "text-embedding-3-small",
      }),
    )

    expect(error).toMatchObject({ kind: "invalid-response" })
  })
})
