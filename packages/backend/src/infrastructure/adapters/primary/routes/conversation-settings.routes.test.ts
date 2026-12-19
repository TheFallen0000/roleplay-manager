import { once } from "node:events"
import type { Server } from "node:http"

import express from "express"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Logger } from "../../../../domain/ports/logger.port"
import { buildErrorHandler } from "../middlewares/error-handler"
import { buildConversationRouter } from "./conversation.routes"

const logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger

describe("conversation settings route", () => {
  let server: Server | undefined

  afterEach(async () => {
    if (!server) return
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => (error ? reject(error) : resolve()))
    })
    server = undefined
  })

  const startServer = async (execute: ReturnType<typeof vi.fn>) => {
    const app = express()
    app.use(express.json())
    app.use(
      buildConversationRouter({
        updateConversationSettings: { execute },
      } as never),
    )
    app.use(buildErrorHandler(logger))
    server = app.listen(0)
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") {
      throw new Error("No server port")
    }
    return `http://127.0.0.1:${address.port}`
  }

  it("pasa el estilo de mensaje y los colores de diálogo al caso de uso", async () => {
    const execute = vi.fn(async () => ({ id: "conv-1" }))
    const baseUrl = await startServer(execute)

    const response = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messageStyle: "novel",
        characterDialogueColor: "#7c3aed",
        userDialogueColor: null,
      }),
    })

    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledWith("conv-1", {
      messageStyle: "novel",
      characterDialogueColor: "#7c3aed",
      userDialogueColor: null,
    })
  })

  it("rechaza un color de diálogo que no sea #RRGGBB", async () => {
    const execute = vi.fn()
    const baseUrl = await startServer(execute)

    const response = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ characterDialogueColor: "violet" }),
    })

    expect(response.status).toBe(400)
    expect(execute).not.toHaveBeenCalled()
  })

  it("pasa la política de contexto al caso de uso", async () => {
    const execute = vi.fn(async () => ({ id: "conv-1" }))
    const baseUrl = await startServer(execute)

    const response = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contextPolicy: "deep" }),
    })

    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledWith("conv-1", { contextPolicy: "deep" })
  })

  it("rechaza una política de contexto desconocida", async () => {
    const execute = vi.fn()
    const baseUrl = await startServer(execute)

    const response = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contextPolicy: "turbo" }),
    })

    expect(response.status).toBe(400)
    expect(execute).not.toHaveBeenCalled()
  })

  it("accepts the explicit threshold flag and the three overrides including boundaries and null", async () => {
    const execute = vi.fn(async () => ({ id: "conv-1" }))
    const baseUrl = await startServer(execute)

    const response = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        compactionThresholdExplicit: true,
        memoryOverride: 8192,
        summaryOutputOverride: 4096,
        summaryMemoryOverride: 0,
      }),
    })
    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledWith("conv-1", {
      compactionThresholdExplicit: true,
      memoryOverride: 8192,
      summaryOutputOverride: 4096,
      summaryMemoryOverride: 0,
    })

    execute.mockClear()
    const reset = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        memoryOverride: null,
        summaryOutputOverride: null,
        summaryMemoryOverride: null,
      }),
    })
    expect(reset.status).toBe(200)
    expect(execute).toHaveBeenCalledWith("conv-1", {
      memoryOverride: null,
      summaryOutputOverride: null,
      summaryMemoryOverride: null,
    })
  })

  it.each([
    ["memoryOverride", 8193],
    ["summaryOutputOverride", 4097],
    ["summaryMemoryOverride", 8193],
    ["memoryOverride", -1],
    ["summaryOutputOverride", -1],
    ["summaryMemoryOverride", -1],
    ["memoryOverride", 12.5],
    ["summaryOutputOverride", 100.25],
    ["summaryMemoryOverride", 1.5],
  ])("rejects %s=%s with a 400", async (field, value) => {
    const execute = vi.fn()
    const baseUrl = await startServer(execute)

    const response = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    })

    expect(response.status).toBe(400)
    expect(execute).not.toHaveBeenCalled()
  })

  it("does not send absent override fields", async () => {
    const execute = vi.fn(async () => ({ id: "conv-1" }))
    const baseUrl = await startServer(execute)

    const response = await fetch(`${baseUrl}/conversations/conv-1/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ temperature: 0.5 }),
    })

    expect(response.status).toBe(200)
    expect(execute).toHaveBeenCalledWith("conv-1", { temperature: 0.5 })
  })
})
