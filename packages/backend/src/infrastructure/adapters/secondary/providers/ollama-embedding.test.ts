import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Logger } from "../../../../domain/ports/logger.port"
import { OllamaAdapter } from "./ollama.adapter"

const silentLogger: Logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(function (this: Logger) {
    return this
  }),
}

const buildAdapter = (): OllamaAdapter =>
  new OllamaAdapter({
    baseUrl: "http://localhost:11434",
    timeoutMs: 5000,
    streamingTimeoutMs: 5000,
    logger: silentLogger,
  })

const mockJson = (body: unknown, ok = true, status = 200) => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const mockNonJson = (status = 200) => {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status,
    json: async () => {
      throw new SyntaxError("Unexpected token")
    },
  }) as unknown as typeof fetch
}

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

describe("OllamaAdapter - embeddings", () => {
  let originalFetch: typeof fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it("posts the texts to /api/embed and returns L2-normalized vectors", async () => {
    const fetchMock = mockJson({
      embeddings: [
        [3, 4],
        [0, 5],
      ],
    })

    const result = await buildAdapter().embed({
      texts: ["El dragón", "El wyrm"],
      model: "nomic-embed-text",
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("http://localhost:11434/api/embed")
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body as string)).toEqual({
      model: "nomic-embed-text",
      input: ["El dragón", "El wyrm"],
    })

    expect(result.model).toBe("nomic-embed-text")
    expect(result.dimension).toBe(2)
    expect(result.vectors).toHaveLength(2)
    for (const vector of result.vectors) {
      expect(coarseLength(vector)).toBeCloseTo(1, 6)
    }
    expect(result.vectors[0][0]).toBeCloseTo(0.6, 6)
    expect(result.vectors[0][1]).toBeCloseTo(0.8, 6)
  })

  it.each([429, 500, 503, 408])(
    "translates HTTP %s into a transient EmbeddingProviderError with the status",
    async (status) => {
      mockJson({ error: "busy" }, false, status)

      const error = await expectEmbeddingError(
        buildAdapter().embed({ texts: ["hola"], model: "nomic-embed-text" }),
      )

      expect(error).toMatchObject({ kind: "transient", httpStatus: status })
    },
  )

  it.each([400, 401, 403, 404, 422])(
    "translates HTTP %s into a permanent EmbeddingProviderError with the status",
    async (status) => {
      mockJson({ error: "invalid" }, false, status)

      const error = await expectEmbeddingError(
        buildAdapter().embed({ texts: ["hola"], model: "missing" }),
      )

      expect(error).toMatchObject({ kind: "permanent", httpStatus: status })
    },
  )

  it("translates an AbortError into a transient error without an HTTP status", async () => {
    const abort = new Error("aborted")
    abort.name = "AbortError"
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(abort) as unknown as typeof fetch

    const error = await expectEmbeddingError(
      buildAdapter().embed({ texts: ["hola"], model: "llama3" }),
    )

    expect(error).toMatchObject({ kind: "transient", httpStatus: null })
  })

  it("translates a non-JSON body into an invalid-response error", async () => {
    mockNonJson()

    const error = await expectEmbeddingError(
      buildAdapter().embed({ texts: ["hola"], model: "nomic-embed-text" }),
    )

    expect(error).toMatchObject({ kind: "invalid-response" })
  })

  it.each([
    ["a missing embeddings field", {}],
    ["an invalid embeddings shape", { embeddings: "not-an-array" }],
  ])("translates %s into an invalid-response error", async (_label, body) => {
    mockJson(body)

    const error = await expectEmbeddingError(
      buildAdapter().embed({ texts: ["hola"], model: "nomic-embed-text" }),
    )

    expect(error).toMatchObject({ kind: "invalid-response" })
  })
})
