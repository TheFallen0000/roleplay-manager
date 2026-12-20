import { once } from "node:events"
import type { Server } from "node:http"

import express from "express"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { EmbeddingConfigDTO } from "@workspace/shared/types/embedding"

import { buildErrorHandler } from "../middlewares/error-handler"
import { buildSettingsEmbeddingRouter } from "./settings-embedding.routes"

const fakeLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(() => fakeLogger),
}

const config: EmbeddingConfigDTO = {
  provider: "ollama",
  providerInstanceId: null,
  models: { ollama: "nomic-embed-text" },
  hasApiKey: false,
  enabled: true,
  dimension: 8,
  status: { indexed: 2, missing: 1 },
  targetLocality: "local",
  retry: { enabled: true, maxAttempts: 3 },
  remoteReindexLimit: 200,
  reindex: {
    status: "completed",
    target: {
      provider: "ollama",
      providerInstanceId: null,
      model: "nomic-embed-text",
    },
    startedAt: "2026-12-06T10:00:00.000Z",
    finishedAt: "2026-12-06T10:00:03.000Z",
    indexed: 2,
    failed: 0,
    missing: 1,
    errorCode: null,
  },
  messageRag: {
    enabled: false,
    remoteMessageLimit: 200,
    reindex: {
      status: "idle",
      target: null,
      startedAt: null,
      finishedAt: null,
      indexed: 0,
      failed: 0,
      missing: null,
      errorCode: null,
      limitReached: false,
    },
    status: { indexedMessages: 0, missingMessages: 0 },
  },
}

describe("settings embedding routes", () => {
  let server: Server | undefined

  afterEach(async () => {
    if (!server) return
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => (error ? reject(error) : resolve()))
    })
    server = undefined
  })

  const start = async (deps: {
    getEmbeddingConfig: { execute: ReturnType<typeof vi.fn> }
    configureEmbedding: { execute: ReturnType<typeof vi.fn> }
    embeddingReindex: { runNow: ReturnType<typeof vi.fn> }
    messageRagReindex?: { runNow: ReturnType<typeof vi.fn> }
  }): Promise<string> => {
    const app = express()
    app.use(express.json())
    app.use(
      "/settings",
      buildSettingsEmbeddingRouter({
        ...deps,
        messageRagReindex: deps.messageRagReindex ?? { runNow: vi.fn() },
      } as never),
    )
    app.use(buildErrorHandler(fakeLogger as never))
    server = app.listen(0)
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") {
      throw new Error("No server port")
    }
    return `http://127.0.0.1:${address.port}`
  }

  it("GET /embeddings returns the config and the reindex state without an API key", async () => {
    const execute = vi.fn(async () => config)
    const base = await start({
      getEmbeddingConfig: { execute },
      configureEmbedding: { execute: vi.fn() },
      embeddingReindex: { runNow: vi.fn() },
    })

    const response = await fetch(`${base}/settings/embeddings`)

    expect(response.status).toBe(200)
    const body = (await response.json()) as EmbeddingConfigDTO
    expect(body).toEqual(config)
    expect(body.reindex).toEqual(config.reindex)
    expect(JSON.stringify(body)).not.toContain("sk-secret")
  })

  it("PUT /embeddings persists the config and returns the DTO with a pending reindex", async () => {
    const execute = vi.fn(async () => config)
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => config) },
      configureEmbedding: { execute },
      embeddingReindex: { runNow: vi.fn() },
    })
    const payload = {
      provider: "ollama",
      providerInstanceId: null,
      models: { ollama: "nomic-embed-text" },
    }

    const response = await fetch(`${base}/settings/embeddings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })

    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledWith(payload)
    const body = (await response.json()) as EmbeddingConfigDTO
    expect(body).toEqual(config)
    expect(body.reindex).toEqual(config.reindex)
    expect(JSON.stringify(body)).not.toContain("sk-secret")
  })

  it("PUT /embeddings rejects an unknown provider", async () => {
    const execute = vi.fn()
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => config) },
      configureEmbedding: { execute },
      embeddingReindex: { runNow: vi.fn() },
    })

    const response = await fetch(`${base}/settings/embeddings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "not-a-provider",
        providerInstanceId: null,
        models: {},
      }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it("PUT /embeddings accepts guardrail fields and the remote confirmation flag", async () => {
    const execute = vi.fn(async () => {})
    const updated: EmbeddingConfigDTO = {
      ...config,
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
      targetLocality: "remote",
      retry: { enabled: false, maxAttempts: 4 },
      remoteReindexLimit: 500,
    }
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => updated) },
      configureEmbedding: { execute },
      embeddingReindex: { runNow: vi.fn() },
    })
    const payload = {
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
      retry: { enabled: false, maxAttempts: 4 },
      remoteReindexLimit: 500,
      confirmRemoteReindex: true,
    }

    const response = await fetch(`${base}/settings/embeddings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })

    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledWith(payload)
    expect(await response.json()).toEqual(updated)
  })

  it.each([
    ["maxAttempts below min", { retry: { maxAttempts: 0 } }],
    ["maxAttempts above max", { retry: { maxAttempts: 6 } }],
    ["maxAttempts wrong type", { retry: { maxAttempts: "abc" } }],
    ["remoteReindexLimit below min", { remoteReindexLimit: 0 }],
    ["remoteReindexLimit above max", { remoteReindexLimit: 10001 }],
  ])("PUT /embeddings rejects %s with 400 VALIDATION_ERROR", async (_label, extra) => {
    const execute = vi.fn()
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => config) },
      configureEmbedding: { execute },
      embeddingReindex: { runNow: vi.fn() },
    })

    const response = await fetch(`${base}/settings/embeddings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "ollama",
        providerInstanceId: null,
        models: { ollama: "nomic-embed-text" },
        ...extra,
      }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it("PUT /embeddings keeps the pending reindex state returned after a target change", async () => {
    const pendingConfig: EmbeddingConfigDTO = {
      ...config,
      provider: "openai-compatible",
      providerInstanceId: "inst-1",
      models: { openaiCompatible: "text-embedding-3-small" },
      targetLocality: "remote",
      reindex: {
        ...config.reindex,
        status: "pending",
        target: {
          provider: "openai-compatible",
          providerInstanceId: "inst-1",
          model: "text-embedding-3-small",
        },
        startedAt: null,
        finishedAt: null,
        indexed: 0,
        failed: 0,
        missing: null,
      },
    }
    const execute = vi.fn(async () => {})
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => pendingConfig) },
      configureEmbedding: { execute },
      embeddingReindex: { runNow: vi.fn() },
    })

    const response = await fetch(`${base}/settings/embeddings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai-compatible",
        providerInstanceId: "inst-1",
        models: { openaiCompatible: "text-embedding-3-small" },
        confirmRemoteReindex: true,
      }),
    })

    expect(response.status).toBe(200)
    const body = (await response.json()) as EmbeddingConfigDTO
    expect(body).toEqual(pendingConfig)
    expect(body.reindex.status).toBe("pending")
  })

  it("POST /embeddings/reindex goes through the single-flight scheduler", async () => {
    const runNow = vi.fn(async () => ({
      indexed: 3,
      missing: 1,
      failed: 0,
    }))
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => config) },
      configureEmbedding: { execute: vi.fn() },
      embeddingReindex: { runNow },
    })

    const response = await fetch(`${base}/settings/embeddings/reindex`, {
      method: "POST",
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      indexed: 3,
      missing: 1,
      failed: 0,
    })
    expect(runNow).toHaveBeenCalledTimes(1)
    expect(runNow).toHaveBeenCalledWith()
  })

  it("CFG4: PUT /embeddings forwards messageRag fields", async () => {
    const execute = vi.fn(async () => {})
    const updated: EmbeddingConfigDTO = {
      ...config,
      messageRag: {
        ...config.messageRag,
        enabled: true,
        remoteMessageLimit: 500,
      },
    }
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => updated) },
      configureEmbedding: { execute },
      embeddingReindex: { runNow: vi.fn() },
    })
    const payload = {
      provider: "ollama",
      providerInstanceId: null,
      models: { ollama: "nomic-embed-text" },
      messageRag: {
        enabled: true,
        remoteMessageLimit: 500,
        confirmRemoteMessageRag: true,
      },
    }

    const response = await fetch(`${base}/settings/embeddings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })

    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledWith(payload)
    expect(await response.json()).toEqual(updated)
  })

  it.each([
    ["messageRag remoteMessageLimit below min", { messageRag: { remoteMessageLimit: 0 } }],
    ["messageRag remoteMessageLimit above max", { messageRag: { remoteMessageLimit: 10001 } }],
    ["messageRag remoteMessageLimit float", { messageRag: { remoteMessageLimit: 1.5 } }],
    ["messageRag remoteMessageLimit wrong type", { messageRag: { remoteMessageLimit: "abc" } }],
    ["messageRag enabled wrong type", { messageRag: { enabled: "yes" } }],
  ])("CFG4: PUT /embeddings rejects %s with 400 VALIDATION_ERROR", async (_label, extra) => {
    const execute = vi.fn()
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => config) },
      configureEmbedding: { execute },
      embeddingReindex: { runNow: vi.fn() },
    })

    const response = await fetch(`${base}/settings/embeddings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "ollama",
        providerInstanceId: null,
        models: { ollama: "nomic-embed-text" },
        ...extra,
      }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it("CFG4: POST /embeddings/message-rag/reindex returns the reindex result DTO", async () => {
    const runNow = vi.fn(async () => ({
      indexed: 5,
      missing: 2,
      failed: 0,
      limitReached: true,
    }))
    const base = await start({
      getEmbeddingConfig: { execute: vi.fn(async () => config) },
      configureEmbedding: { execute: vi.fn() },
      embeddingReindex: { runNow: vi.fn() },
      messageRagReindex: { runNow },
    })

    const response = await fetch(
      `${base}/settings/embeddings/message-rag/reindex`,
      { method: "POST" },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      indexed: 5,
      missing: 2,
      failed: 0,
      limitReached: true,
    })
    expect(runNow).toHaveBeenCalledTimes(1)
    expect(runNow).toHaveBeenCalledWith()
  })
})
