import { describe, it, expect } from "vitest"

import { UpdateConversationSettingsUseCase } from "./update-conversation-settings.use-case"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { ProviderRegistry } from "../../../domain/ports/provider.port"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { Logger } from "../../../domain/ports/logger.port"
import type { CharacterAssetRepository, CharacterAssetStorage } from "../../../domain/ports/character-asset.repository"
import type { PlayerCharacterRepository } from "../../../domain/ports/player-character.repository"
import type { PlayerCharacter } from "../../../domain/entities/player-character.entity"
import type { CharacterAssetMetadata } from "../../../domain/ports/character-asset.repository"
import { Conversation } from "../../../domain/entities/conversation.entity"
import { Character } from "../../../domain/entities/character.entity"
import { CharacterVersion } from "../../../domain/entities/character-version.entity"

const playerCharacterRepository = {
  findById: async (id: string) =>
    id === "pc-1"
      ? ({
          id: "pc-1",
          name: "Alice",
          description: "Exploradora",
        } as unknown as PlayerCharacter)
      : null,
  list: async () => [],
  create: async (pc: unknown) => pc,
  update: async (pc: unknown) => pc,
  delete: async () => {},
} as unknown as PlayerCharacterRepository

const now = new Date()
const character = Character.create({ id: "char-1", name: "Test", createdAt: now, updatedAt: now })
const version = CharacterVersion.create({
  id: "ver-1", characterId: "char-1", name: "Test",
  subtitle: null, profileImageAssetId: null,
  description: "A test character", instructions: null,
  greeting: "Hello!", versionNumber: 1, createdAt: now, cards: [],
})

const conversationProps = {
  id: "conv-1",
  versionId: "ver-1",
  title: null,
  titleSource: null,
  model: null,
  provider: null,
  providerInstanceId: null,
  recentMessageCount: 10,
  summaryFrequency: 20,
  contextWindow: 8192,
  compactionThreshold: 80,
  temperature: 0.7,
  maxTokens: 2048,
  topP: 0.9,
  frequencyPenalty: 0,
  presencePenalty: 0,
  stopSequences: [],
  memoryProposalMode: "auto" as const,
  createdAt: now,
  updatedAt: now,
}

const existingConv = Conversation.create(conversationProps)

let capturedSettingsId: string | undefined
let capturedSettings: Record<string, unknown> = {}

const buildConversationRepo = (
  conversation: Conversation,
  others: Conversation[] = [],
): ConversationRepository => ({
  create: async (c) => c,
  findById: async () => conversation,
  listByCharacterId: async () => [],
  listByCharacterIds: async () => [],
  list: async () => others,
  // The settings update has already persisted the new asset, so only other
  // conversations (branches) can still reference the old one.
  existsByAssetId: async (assetId: string) =>
    others.some(
      (item) =>
        item.customProfileImageAssetId === assetId ||
        item.backgroundImageAssetId === assetId,
    ),
  update: async (c) => c,
  updateSettings: async (id: string, settings: any) => {
    capturedSettingsId = id
    capturedSettings = settings
    return conversation
  },
  clearProviderInstanceId: async () => {},
})

const buildCharacterRepo = (): CharacterRepository => ({
  createWithFirstVersion: async () => ({ character, version }),
  findById: async () => ({ character, currentVersion: version }),
  list: async () => [],
  update: async (c) => c,
  delete: async () => {},
  findVersionById: async () => version,
  findVersionsByCharacterId: async () => [],
  findMaxVersionNumber: async () => 0,
  saveVersion: async (v) => v,
  updateProfileImageAssetId: async () => {},
})

const buildProviderRegistry = (): ProviderRegistry => ({
  getAdapter: async () => null,
  createAdapter: () => {
    throw new Error("not implemented")
  },
  listRegistered: () => [],
})

const buildProviderInstanceRepo = (): ProviderInstanceRepository => ({
  create: async () => ({
    id: "inst-1",
    providerId: "openai-compatible" as const,
    name: "Test",
    kind: "openai-compatible",
    baseUrl: "https://example.com",
    url: "https://example.com",
    apiKey: null,
    hasApiKey: false,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }),
  findById: async () => null,
  list: async () => [],
  delete: async () => {},
  update: async (_id, _input) => ({
    id: "inst-1",
    providerId: "openai-compatible" as const,
    name: "Test",
    kind: "openai-compatible",
    baseUrl: "https://example.com",
    url: "https://example.com",
    apiKey: null,
    hasApiKey: false,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }),
})

const buildLogger = (): Logger => ({
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => buildLogger(),
})

let deletedAssetIds: string[] = []

const buildAssetRepo = (): CharacterAssetRepository => ({
  create: async () => {},
  findById: async (id: string): Promise<CharacterAssetMetadata | null> => {
    if (id === "asset-1" || id === "asset-2") {
      return {
        id,
        characterId: "char-1",
        mimeType: "image/png",
        sizeBytes: 10,
        extension: "png",
        width: 1,
        height: 1,
        createdAt: now,
      }
    }
    return null
  },
  findByCharacterId: async () => [],
  deleteById: async (id) => { deletedAssetIds.push(id) },
})

const buildAssetStorage = (): CharacterAssetStorage => ({
  write: async () => {},
  read: async () => {
    throw new Error("not implemented")
  },
  delete: async () => {},
})

function buildUseCase(
  conv: Conversation = existingConv,
  others: Conversation[] = [],
) {
  capturedSettings = {}
  capturedSettingsId = undefined
  deletedAssetIds = []
  return new UpdateConversationSettingsUseCase(
    buildConversationRepo(conv, others),
    buildCharacterRepo(),
    buildProviderRegistry(),
    buildProviderInstanceRepo(),
    buildLogger(),
    buildAssetRepo(),
    buildAssetStorage(),
    playerCharacterRepository,
  )
}

describe("UpdateConversationSettingsUseCase", () => {
  it("capa recentMessageCount cuando ambos campos violan el invariante", async () => {
    const useCase = buildUseCase()
    await useCase.execute("conv-1", {
      recentMessageCount: 20,
      summaryFrequency: 15,
    })
    expect(capturedSettings.recentMessageCount).toBe(14)
    expect(capturedSettings.summaryFrequency).toBe(15)
  })

  it("capa recentMessageCount contra summaryFrequency actual cuando solo viene recent", async () => {
    const useCase = buildUseCase()
    await useCase.execute("conv-1", {
      recentMessageCount: 30,
    })
    expect(capturedSettings.recentMessageCount).toBe(19)
    expect(capturedSettings.summaryFrequency).toBeUndefined()
  })

  it("no modifica valores válidos", async () => {
    const useCase = buildUseCase()
    await useCase.execute("conv-1", {
      recentMessageCount: 5,
      summaryFrequency: 25,
    })
    expect(capturedSettings.recentMessageCount).toBe(5)
    expect(capturedSettings.summaryFrequency).toBe(25)
  })

  it("no modifica recentMessageCount cuando solo cambia summaryFrequency", async () => {
    const useCase = buildUseCase()
    await useCase.execute("conv-1", {
      summaryFrequency: 30,
    })
    expect(capturedSettings.recentMessageCount).toBeUndefined()
    expect(capturedSettings.summaryFrequency).toBe(30)
  })

  it("capa el umbral de compactación al rango permitido", async () => {
    const useCase = buildUseCase()
    await useCase.execute("conv-1", { compactionThreshold: 10 })
    expect(capturedSettings.compactionThreshold).toBe(50)
  })

  it("persiste la política de contexto", async () => {
    const useCase = buildUseCase()

    await useCase.execute("conv-1", { contextPolicy: "deep" })

    expect(capturedSettings.contextPolicy).toBe("deep")
  })

  it("rechaza una política de contexto desconocida", async () => {
    const useCase = buildUseCase()

    await expect(
      useCase.execute("conv-1", { contextPolicy: "turbo" as never }),
    ).rejects.toMatchObject({ code: "INVALID_CONTEXT_POLICY" })
    expect(capturedSettings.contextPolicy).toBeUndefined()
  })

  it("expone contextPolicy en el DTO de la conversación", async () => {
    const useCase = buildUseCase()

    const result = await useCase.execute("conv-1", {})

    expect(result.contextPolicy).toBe("balanced")
  })

  it("rechaza una reserva de respuesta que no cabe en la ventana", async () => {
    const useCase = buildUseCase()
    await expect(
      useCase.execute("conv-1", { maxTokens: 9_000 }),
    ).rejects.toThrow("The reply budget must be lower than the context window.")
  })

  it("acepta customProfileImageAssetId y no borra assets previos cuando no hay override", async () => {
    const useCase = buildUseCase()
    const result = await useCase.execute("conv-1", {
      customProfileImageAssetId: "asset-1",
    })
    expect(capturedSettings.customProfileImageAssetId).toBe("asset-1")
    expect(deletedAssetIds).toEqual([])
    expect(result.customProfileImageAssetId).toBeNull()
  })

  it("borra el override anterior al reemplazarlo", async () => {
    const conv = existingConv.withCustomProfileImageAssetId("asset-1")
    const useCase = buildUseCase(conv)
    await useCase.execute("conv-1", {
      customProfileImageAssetId: "asset-2",
    })
    expect(deletedAssetIds).toEqual(["asset-1"])
  })

  it("borra el override anterior al limpiarlo", async () => {
    const conv = existingConv.withCustomProfileImageAssetId("asset-1")
    const useCase = buildUseCase(conv)
    await useCase.execute("conv-1", {
      customProfileImageAssetId: null,
    })
    expect(deletedAssetIds).toEqual(["asset-1"])
  })

  it("no borra nada al reenviar el mismo override", async () => {
    const conv = existingConv.withCustomProfileImageAssetId("asset-1")
    const useCase = buildUseCase(conv)
    await useCase.execute("conv-1", {
      customProfileImageAssetId: "asset-1",
    })
    expect(deletedAssetIds).toEqual([])
  })

  it("rechaza un asset inexistente", async () => {
    const useCase = buildUseCase()
    await expect(
      useCase.execute("conv-1", { customProfileImageAssetId: "missing" }),
    ).rejects.toThrow("not found")
    expect(deletedAssetIds).toEqual([])
  })

  it("persiste la persona elegida", async () => {
    const useCase = buildUseCase()

    await useCase.execute("conv-1", { playerCharacterId: "pc-1" })

    expect(capturedSettings.playerCharacterId).toBe("pc-1")
  })

  it("permite limpiar la persona", async () => {
    const useCase = buildUseCase()

    await useCase.execute("conv-1", { playerCharacterId: null })

    expect(capturedSettings.playerCharacterId).toBeNull()
  })

  it("rechaza una persona inexistente", async () => {
    const useCase = buildUseCase()

    await expect(
      useCase.execute("conv-1", { playerCharacterId: "missing" }),
    ).rejects.toThrow("Player character with id 'missing' not found.")
    expect(capturedSettings.playerCharacterId).toBeUndefined()
  })

  it("acepta fondo, ajuste y capa el velo", async () => {
    const useCase = buildUseCase()

    await useCase.execute("conv-1", {
      backgroundImageAssetId: "asset-1",
      backgroundFit: "contain",
      backgroundScrim: 150,
    })

    expect(capturedSettings.backgroundImageAssetId).toBe("asset-1")
    expect(capturedSettings.backgroundFit).toBe("contain")
    expect(capturedSettings.backgroundScrim).toBe(100)
  })

  it("capa un velo negativo a 0", async () => {
    const useCase = buildUseCase()

    await useCase.execute("conv-1", { backgroundScrim: -20 })

    expect(capturedSettings.backgroundScrim).toBe(0)
  })

  it("rechaza un fondo inexistente", async () => {
    const useCase = buildUseCase()

    await expect(
      useCase.execute("conv-1", { backgroundImageAssetId: "missing" }),
    ).rejects.toThrow("not found")
    expect(deletedAssetIds).toEqual([])
  })

  it("borra el fondo anterior al reemplazarlo si nadie más lo usa", async () => {
    const conv = existingConv.withBackgroundImageAssetId("asset-1")
    const useCase = buildUseCase(conv)

    await useCase.execute("conv-1", { backgroundImageAssetId: "asset-2" })

    expect(deletedAssetIds).toEqual(["asset-1"])
  })

  it("no borra el fondo anterior si otra conversación lo comparte", async () => {
    const conv = existingConv.withBackgroundImageAssetId("asset-1")
    const branch = {
      backgroundImageAssetId: "asset-1",
      customProfileImageAssetId: null,
    } as unknown as Conversation
    const useCase = buildUseCase(conv, [branch])

    await useCase.execute("conv-1", { backgroundImageAssetId: null })

    expect(deletedAssetIds).toEqual([])
  })

  it("no borra la imagen personalizada si otra rama la comparte", async () => {
    const conv = existingConv.withCustomProfileImageAssetId("asset-1")
    const branch = {
      customProfileImageAssetId: "asset-1",
      backgroundImageAssetId: null,
    } as unknown as Conversation
    const useCase = buildUseCase(conv, [branch])

    await useCase.execute("conv-1", { customProfileImageAssetId: null })

    expect(deletedAssetIds).toEqual([])
  })

  it("acepta y guarda el estilo de mensaje y los colores de diálogo", async () => {
    const useCase = buildUseCase()

    await useCase.execute("conv-1", {
      messageStyle: "document",
      characterDialogueColor: "#7c3aed",
      userDialogueColor: null,
    })

    expect(capturedSettings.messageStyle).toBe("document")
    expect(capturedSettings.characterDialogueColor).toBe("#7c3aed")
    expect(capturedSettings.userDialogueColor).toBeNull()
  })

  it("rechaza un estilo de mensaje desconocido", async () => {
    const useCase = buildUseCase()

    await expect(
      useCase.execute("conv-1", { messageStyle: "fancy" as never }),
    ).rejects.toThrow("Invalid message style")
  })

  it("rechaza un color de diálogo que no sea #RRGGBB", async () => {
    const useCase = buildUseCase()

    await expect(
      useCase.execute("conv-1", { characterDialogueColor: "violet" }),
    ).rejects.toThrow("dialogue colour")
  })

  it("rechaza una ventana de trabajo mayor que la ventana bruta", async () => {
    const useCase = buildUseCase()

    await expect(
      useCase.execute("conv-1", {
        contextWindow: 8_192,
        workingWindow: 9_000,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONTEXT_BUDGET" })
  })

  it("persiste una ventana de trabajo que cabe en la ventana bruta", async () => {
    const useCase = buildUseCase()

    await useCase.execute("conv-1", {
      contextWindow: 8_192,
      workingWindow: 5_735,
    })

    expect(capturedSettings.contextWindow).toBe(8_192)
    expect(capturedSettings.workingWindow).toBe(5_735)
  })

  it("keeps a stored working window that leaves exactly the reply reserve", async () => {
    const conversation = Conversation.create({
      id: "conv-1",
      versionId: "ver-1",
      title: null,
      titleSource: null,
      model: null,
      provider: null,
      providerInstanceId: null,
      recentMessageCount: 10,
      summaryFrequency: 20,
      contextWindow: 10_000,
      workingWindow: 8_000,
      compactionThreshold: 80,
      temperature: 0.7,
      maxTokens: 2_000,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      stopSequences: [],
      memoryProposalMode: "auto",
      createdAt: now,
      updatedAt: now,
    })
    const useCase = buildUseCase(conversation)

    await useCase.execute("conv-1", { contextWindow: 10_000 })

    expect(capturedSettings.workingWindow).toBeUndefined()
  })

  it("rejects an explicit working window that leaves no room for the reply", async () => {
    const useCase = buildUseCase()

    await expect(
      useCase.execute("conv-1", {
        contextWindow: 10_000,
        maxTokens: 2_000,
        workingWindow: 8_001,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONTEXT_BUDGET" })
  })

  it("clears the stored working window when the raw window is lowered", async () => {
    const conversation = Conversation.create({
      id: "conv-1",
      versionId: "ver-1",
      title: null,
      titleSource: null,
      model: null,
      provider: null,
      providerInstanceId: null,
      recentMessageCount: 10,
      summaryFrequency: 20,
      contextWindow: 8_192,
      workingWindow: 5_735,
      compactionThreshold: 80,
      temperature: 0.7,
      maxTokens: 2_048,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      stopSequences: [],
      memoryProposalMode: "auto",
      createdAt: now,
      updatedAt: now,
    })
    const useCase = buildUseCase(conversation)

    await useCase.execute("conv-1", { contextWindow: 4_000 })

    expect(capturedSettings.workingWindow).toBeNull()
  })

  it("clamps overrides at the boundary and keeps null and 0 as explicit values", async () => {
    await buildUseCase().execute("conv-1", {
      memoryOverride: 10_000,
      summaryOutputOverride: 5_000,
      summaryMemoryOverride: -5,
    })
    expect(capturedSettings).toMatchObject({
      memoryOverride: 8192,
      summaryOutputOverride: 4096,
      summaryMemoryOverride: 0,
    })

    await buildUseCase().execute("conv-1", {
      memoryOverride: null,
      summaryOutputOverride: 0,
      summaryMemoryOverride: 700,
    })
    expect(capturedSettings).toMatchObject({
      memoryOverride: null,
      summaryOutputOverride: 0,
      summaryMemoryOverride: 700,
    })
  })

  it("returns the context override and explicit threshold fields in the DTO", async () => {
    const conversation = Conversation.create({
      ...conversationProps,
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
      memoryOverride: 700,
      summaryOutputOverride: 400,
      summaryMemoryOverride: 300,
    })

    const result = await buildUseCase(conversation).execute("conv-1", {})

    expect(result).toMatchObject({
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
      memoryOverride: 700,
      summaryOutputOverride: 400,
      summaryMemoryOverride: 300,
    })
  })

  it("derives explicit from a legacy threshold-only update", async () => {
    await buildUseCase().execute("conv-1", { compactionThreshold: 85 })
    expect(capturedSettings).toMatchObject({
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
    })

    const explicit85 = Conversation.create({
      ...conversationProps,
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
    })
    await buildUseCase(explicit85).execute("conv-1", {
      compactionThreshold: 80,
    })
    expect(capturedSettings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
    })
  })

  it("keeps the current threshold when only the flag is set to true", async () => {
    await buildUseCase().execute("conv-1", {
      compactionThresholdExplicit: true,
    })

    expect(capturedSettings.compactionThresholdExplicit).toBe(true)
    expect(capturedSettings.compactionThreshold ?? 80).toBe(80)
  })

  it("resets to the canonical 80/false pair when the flag is false", async () => {
    const explicit85 = Conversation.create({
      ...conversationProps,
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
    })

    await buildUseCase(explicit85).execute("conv-1", {
      compactionThresholdExplicit: false,
    })
    expect(capturedSettings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
    })
  })

  it("lets the explicit flag win when both threshold and flag are sent", async () => {
    await buildUseCase().execute("conv-1", {
      compactionThreshold: 85,
      compactionThresholdExplicit: false,
    })
    expect(capturedSettings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: false,
    })

    await buildUseCase().execute("conv-1", {
      compactionThreshold: 80,
      compactionThresholdExplicit: true,
    })
    expect(capturedSettings).toMatchObject({
      compactionThreshold: 80,
      compactionThresholdExplicit: true,
    })
  })

  it("leaves all new fields absent when they are not sent", async () => {
    const conversation = Conversation.create({
      ...conversationProps,
      compactionThreshold: 85,
      compactionThresholdExplicit: true,
      memoryOverride: 700,
      summaryOutputOverride: 400,
      summaryMemoryOverride: 300,
    })
    const result = await buildUseCase(conversation).execute("conv-1", {})

    expect(capturedSettings).not.toHaveProperty("compactionThreshold")
    expect(capturedSettings).not.toHaveProperty("compactionThresholdExplicit")
    expect(capturedSettings).not.toHaveProperty("memoryOverride")
    expect(capturedSettings).not.toHaveProperty("summaryOutputOverride")
    expect(capturedSettings).not.toHaveProperty("summaryMemoryOverride")
    expect(capturedSettingsId).toBe("conv-1")
    expect(result.memoryOverride).toBe(700)
  })
})
