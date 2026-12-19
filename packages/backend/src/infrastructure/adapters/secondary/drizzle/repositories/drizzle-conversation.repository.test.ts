import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { buildDatabase, runMigrations } from "../../../../config/database"
import { Conversation } from "../../../../../domain/entities/conversation.entity"
import { characterVersions, characters } from "../schema"
import { DrizzleConversationRepository } from "./drizzle-conversation.repository"

const root = mkdtempSync(join(tmpdir(), "rm-conversation-repository-"))
const db = buildDatabase(join(root, "test.db"))
const client = (db as unknown as { $client: { close: () => void } }).$client
const now = new Date("2026-10-28T12:00:00.000Z")

beforeAll(async () => {
  runMigrations(db)
  await db.insert(characters).values({
    id: "char-1",
    name: "Test",
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(characterVersions).values({
    id: "ver-1",
    characterId: "char-1",
    name: "Test",
    description: "Description",
    greeting: "Hello",
    versionNumber: 1,
    createdAt: now,
  })
})

afterAll(() => {
  client.close()
  rmSync(root, { recursive: true, force: true })
})

describe("DrizzleConversationRepository context window", () => {
  it("persists, updates and clears the context window", async () => {
    const repository = new DrizzleConversationRepository(db)
    await repository.create(
      Conversation.create({
        id: "conv-1",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 32_768,
        compactionThreshold: 80,
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    expect((await repository.findById("conv-1"))?.contextWindow).toBe(32_768)

    await repository.updateSettings("conv-1", { contextWindow: 8_192 })
    expect((await repository.findById("conv-1"))?.contextWindow).toBe(8_192)

    await repository.updateSettings("conv-1", { contextWindow: null })
    expect((await repository.findById("conv-1"))?.contextWindow).toBeNull()
  })

  it("persists the raw and working windows together", async () => {
    const repository = new DrizzleConversationRepository(db)
    await repository.create(
      Conversation.create({
        id: "conv-working",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 8_192,
        workingWindow: 5_735,
        compactionThreshold: 80,
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    const found = await repository.findById("conv-working")
    expect(found?.contextWindow).toBe(8_192)
    expect(found?.workingWindow).toBe(5_735)
  })

  it("keeps legacy rows null and clears the working window on update", async () => {
    const repository = new DrizzleConversationRepository(db)
    await repository.create(
      Conversation.create({
        id: "conv-legacy",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 8_192,
        compactionThreshold: 80,
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    expect((await repository.findById("conv-legacy"))?.workingWindow).toBeNull()

    await repository.updateSettings("conv-legacy", { workingWindow: 5_735 })
    expect((await repository.findById("conv-legacy"))?.workingWindow).toBe(
      5_735,
    )

    await repository.updateSettings("conv-legacy", { workingWindow: null })
    expect((await repository.findById("conv-legacy"))?.workingWindow).toBeNull()
  })

  it("persists and updates the compaction threshold", async () => {
    const repository = new DrizzleConversationRepository(db)
    await repository.create(
      Conversation.create({
        id: "conv-threshold",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 32_768,
        compactionThreshold: 80,
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    expect(
      (await repository.findById("conv-threshold"))?.compactionThreshold,
    ).toBe(80)

    await repository.updateSettings("conv-threshold", {
      compactionThreshold: 60,
    })
    expect(
      (await repository.findById("conv-threshold"))?.compactionThreshold,
    ).toBe(60)
  })

  it("persists, defaults and updates the context policy", async () => {
    const repository = new DrizzleConversationRepository(db)

    await repository.create(
      Conversation.create({
        id: "conv-policy",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 8_192,
        contextPolicy: "deep",
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    expect((await repository.findById("conv-policy"))?.contextPolicy).toBe(
      "deep",
    )

    await repository.updateSettings("conv-policy", { contextPolicy: "fast" })
    expect((await repository.findById("conv-policy"))?.contextPolicy).toBe(
      "fast",
    )

    await repository.updateSettings("conv-policy", { temperature: 0.5 })
    expect((await repository.findById("conv-policy"))?.contextPolicy).toBe(
      "fast",
    )
  })

  it("defaults a conversation created without a policy to balanced", async () => {
    const repository = new DrizzleConversationRepository(db)

    await repository.create(
      Conversation.create({
        id: "conv-policy-default",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 8_192,
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    expect(
      (await repository.findById("conv-policy-default"))?.contextPolicy,
    ).toBe("balanced")
  })

  it("persists, updates and clears the context overrides and explicit flag", async () => {
    const repository = new DrizzleConversationRepository(db)

    await repository.create(
      Conversation.create({
        id: "conv-overrides",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 8_192,
        compactionThreshold: 80,
        compactionThresholdExplicit: true,
        memoryOverride: 1024,
        summaryOutputOverride: 256,
        summaryMemoryOverride: 512,
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    const created = await repository.findById("conv-overrides")
    expect(created?.compactionThreshold).toBe(80)
    expect(created?.compactionThresholdExplicit).toBe(true)
    expect(created?.memoryOverride).toBe(1024)
    expect(created?.summaryOutputOverride).toBe(256)
    expect(created?.summaryMemoryOverride).toBe(512)

    await repository.updateSettings("conv-overrides", {
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
      memoryOverride: 2048,
      summaryOutputOverride: 0,
      summaryMemoryOverride: null,
    })
    const updated = await repository.findById("conv-overrides")
    expect(updated?.compactionThreshold).toBe(80)
    expect(updated?.compactionThresholdExplicit).toBe(false)
    expect(updated?.memoryOverride).toBe(2048)
    expect(updated?.summaryOutputOverride).toBe(0)
    expect(updated?.summaryMemoryOverride).toBeNull()

    await repository.updateSettings("conv-overrides", { temperature: 0.5 })
    const afterTemperature = await repository.findById("conv-overrides")
    expect(afterTemperature?.temperature).toBe(0.5)
    expect(afterTemperature?.compactionThresholdExplicit).toBe(false)
    expect(afterTemperature?.memoryOverride).toBe(2048)
    expect(afterTemperature?.summaryOutputOverride).toBe(0)
    expect(afterTemperature?.summaryMemoryOverride).toBeNull()

    await repository.updateSettings("conv-overrides", {
      memoryOverride: null,
      summaryOutputOverride: null,
      summaryMemoryOverride: null,
    })
    const cleared = await repository.findById("conv-overrides")
    expect(cleared?.memoryOverride).toBeNull()
    expect(cleared?.summaryOutputOverride).toBeNull()
    expect(cleared?.summaryMemoryOverride).toBeNull()
  })

  it("canonicalizes explicit=false to threshold 80 when both are provided", async () => {
    const repository = new DrizzleConversationRepository(db)

    await repository.create(
      Conversation.create({
        id: "conv-overrides-canonical",
        versionId: "ver-1",
        title: null,
        titleSource: null,
        model: "llama3",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 10,
        summaryFrequency: 20,
        contextWindow: 8_192,
        compactionThreshold: 80,
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stopSequences: [],
        memoryProposalMode: "auto",
        createdAt: now,
        updatedAt: now,
      }),
    )

    await repository.updateSettings("conv-overrides-canonical", {
      compactionThreshold: 85,
      compactionThresholdExplicit: false,
    })
    const canonical = await repository.findById("conv-overrides-canonical")
    expect(canonical?.compactionThreshold).toBe(80)
    expect(canonical?.compactionThresholdExplicit).toBe(false)
  })
})
