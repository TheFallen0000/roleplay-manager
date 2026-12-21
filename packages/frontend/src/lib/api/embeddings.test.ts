import { afterEach, describe, expect, it, vi } from "vitest"

import type {
  ConfigureEmbeddingInput,
  ReindexMessageRagResultDTO,
} from "@workspace/shared/types/embedding"

import { apiRequest } from "./client"
import {
  getEmbeddingConfig,
  reindexMemoryEmbeddings,
  reindexMessageRag,
  setEmbeddingConfig,
} from "./embeddings"

vi.mock("./client", () => ({
  apiRequest: vi.fn(),
}))

const apiRequestMock = vi.mocked(apiRequest)

afterEach(() => {
  apiRequestMock.mockReset()
})

describe("embeddings API", () => {
  it("loads the aggregated embedding config from /api/settings/embeddings", async () => {
    apiRequestMock.mockResolvedValue({ provider: null })

    await getEmbeddingConfig()

    expect(apiRequestMock).toHaveBeenCalledWith("/api/settings/embeddings")
  })

  it("persists the config with PUT", async () => {
    apiRequestMock.mockResolvedValue(undefined)
    const input = {
      provider: "ollama" as const,
      providerInstanceId: null,
      models: { ollama: "nomic-embed-text" },
    }

    await setEmbeddingConfig(input)

    expect(apiRequestMock).toHaveBeenCalledWith("/api/settings/embeddings", {
      method: "PUT",
      body: JSON.stringify(input),
    })
  })

  it("serializes the nested messageRag config and confirmation flag", async () => {
    apiRequestMock.mockResolvedValue(undefined)
    const input: ConfigureEmbeddingInput = {
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
      messageRag: {
        enabled: true,
        remoteMessageLimit: 350,
        confirmRemoteMessageRag: true,
      },
    }

    await setEmbeddingConfig(input)

    expect(apiRequestMock).toHaveBeenCalledWith("/api/settings/embeddings", {
      method: "PUT",
      body: JSON.stringify(input),
    })
    const body = JSON.parse(
      (apiRequestMock.mock.calls[0]?.[1] as { body: string }).body,
    ) as ConfigureEmbeddingInput
    expect(body.messageRag).toEqual({
      enabled: true,
      remoteMessageLimit: 350,
      confirmRemoteMessageRag: true,
    })
  })

  it("starts a global reindex with POST and returns its counters", async () => {
    const result = { indexed: 2, missing: 1, failed: 0 }
    apiRequestMock.mockResolvedValue(result)

    const response = await reindexMemoryEmbeddings()

    expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/settings/embeddings/reindex",
      {
        method: "POST",
      },
    )
    expect(response).toEqual(result)
  })

  it("starts a message RAG reindex with POST to its own endpoint", async () => {
    const result: ReindexMessageRagResultDTO = {
      indexed: 5,
      missing: 2,
      failed: 0,
      limitReached: true,
    }
    apiRequestMock.mockResolvedValue(result)

    const response = await reindexMessageRag()

    expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/settings/embeddings/message-rag/reindex",
      {
        method: "POST",
      },
    )
    expect(response).toEqual(result)
  })
})
