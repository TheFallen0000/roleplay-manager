import { describe, it, expect, vi } from "vitest"

import type { ConversationSettingsUpdate } from "@workspace/shared/types/conversation"

import { ApplySettingsTemplateUseCase } from "./apply-settings-template.use-case"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { CharacterAssetRepository } from "../../../domain/ports/character-asset.repository"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { UpdateConversationSettingsUseCase } from "../conversation/update-conversation-settings.use-case"
import type { CharacterAssetWriter } from "../../services/store-character-asset.service"
import { Character } from "../../../domain/entities/character.entity"
import { CharacterVersion } from "../../../domain/entities/character-version.entity"
import {
  Conversation,
  type ConversationProps,
} from "../../../domain/entities/conversation.entity"

const now = new Date("2026-10-06T12:00:00Z")

const char1 = Character.create({ id: "char-1", name: "Lyra", createdAt: now, updatedAt: now })

const ver1 = CharacterVersion.create({
  id: "ver-1", characterId: "char-1", name: "Lyra", subtitle: null,
  profileImageAssetId: null, description: "d", instructions: null,
  greeting: "hi", versionNumber: 1, createdAt: now, cards: [],
})
const ver2 = CharacterVersion.create({
  id: "ver-2", characterId: "char-2", name: "Mira", subtitle: null,
  profileImageAssetId: null, description: "d", instructions: null,
  greeting: "hi", versionNumber: 1, createdAt: now, cards: [],
})

const buildConversation = (
  id: string,
  versionId: string,
  updatedAt = now,
  overrides: Partial<ConversationProps> = {},
) =>
  Conversation.create({
    id,
    versionId,
    title: null,
    titleSource: null,
    model: null,
    provider: null,
    providerInstanceId: null,
    recentMessageCount: 10,
    summaryFrequency: 20,
    temperature: 0.7,
    maxTokens: 2048,
    topP: 0.9,
    frequencyPenalty: 0,
    presencePenalty: 0,
    stopSequences: [],
    memoryProposalMode: "auto",
    createdAt: now,
    updatedAt,
    ...overrides,
  })

const conversations = [
  buildConversation("conv-1", "ver-1", new Date("2026-10-05T10:00:00Z")),
  buildConversation("conv-2", "ver-1", new Date("2026-10-06T10:00:00Z")),
  buildConversation("conv-other", "ver-2"),
]

const buildCharacterRepo = (exists = true): CharacterRepository =>
  ({
    findById: async () => (exists ? { character: char1, currentVersion: ver1 } : null),
    findVersionById: async (id: string) =>
      id === "ver-1" ? ver1 : id === "ver-2" ? ver2 : null,
  }) as unknown as CharacterRepository

const buildConversationRepo = (
  list: Conversation[] = conversations,
): ConversationRepository =>
  ({
    list: async () => list,
    listByCharacterId: async (characterId: string) =>
      list
        .filter((conversation) =>
          characterId === "char-1"
            ? conversation.versionId === "ver-1"
            : conversation.versionId === "ver-2",
        )
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()),
  }) as unknown as ConversationRepository

const buildProviderInstances = (exists: boolean): ProviderInstanceRepository =>
  ({
    findById: async (id: string) => (exists ? { id } : null),
  }) as unknown as ProviderInstanceRepository

const buildUpdateSettings = () => {
  const execute = vi.fn(
    async (_id: string, _settings: ConversationSettingsUpdate) => ({}),
  )
  return { useCase: { execute } as unknown as UpdateConversationSettingsUseCase, execute }
}

const buildAssetRepository = (
  existing: string[] = ["asset-local"],
): CharacterAssetRepository =>
  ({
    findById: async (id: string) => (existing.includes(id) ? { id } : null),
  }) as unknown as CharacterAssetRepository

const buildUseCase = (
  options: {
    characterExists?: boolean
    instanceExists?: boolean
    conversations?: Conversation[]
  } = {},
) => {
  const updateSettings = buildUpdateSettings()
  const store = {
    store: vi.fn(async () => ({ id: "asset-new" })),
  } as unknown as CharacterAssetWriter
  const useCase = new ApplySettingsTemplateUseCase(
    buildCharacterRepo(options.characterExists ?? true),
    buildConversationRepo(options.conversations),
    buildProviderInstances(options.instanceExists ?? true),
    updateSettings.useCase,
    buildAssetRepository(),
    store,
  )
  return { useCase, updateSettings, store }
}

describe("ApplySettingsTemplateUseCase", () => {
  it("applies every setting to all conversations of the character", async () => {
    const { useCase, updateSettings } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: {
        model: "gpt-4o-mini",
        provider: "ollama",
        providerInstanceId: null,
        recentMessageCount: 8,
        summaryFrequency: 15,
        temperature: 0.9,
        maxTokens: 1024,
        topP: 0.8,
        frequencyPenalty: 0.2,
        presencePenalty: -0.2,
        stopSequences: ["END"],
        memoryProposalMode: "manual",
        memoryDecayMode: "off",
        memoryDecayThreshold: 4,
        memoryDecayAgeThreshold: 20,
        memoryDecaySpeed: 5,
        contextPolicy: "deep",
      },
    })

    expect(result).toEqual({ applied: 2, warnings: [] })
    expect(updateSettings.execute).toHaveBeenCalledTimes(2)
    expect(updateSettings.execute).toHaveBeenCalledWith(
      "conv-2",
      expect.objectContaining({
        provider: "ollama",
        providerInstanceId: null,
        model: "gpt-4o-mini",
        recentMessageCount: 8,
        summaryFrequency: 15,
        temperature: 0.9,
        maxTokens: 1024,
        topP: 0.8,
        frequencyPenalty: 0.2,
        presencePenalty: -0.2,
        stopSequences: ["END"],
        memoryProposalMode: "manual",
        memoryDecayMode: "off",
        memoryDecayThreshold: 4,
        memoryDecayAgeThreshold: 20,
        memoryDecaySpeed: 5,
        contextPolicy: "deep",
        force: true,
      }),
    )
    expect(updateSettings.execute).toHaveBeenCalledWith(
      "conv-1",
      expect.any(Object),
    )
    // The other character's conversation is never touched.
    expect(updateSettings.execute).not.toHaveBeenCalledWith(
      "conv-other",
      expect.any(Object),
    )
  })

  it("keeps provider and model when the template instance is missing", async () => {
    const { useCase, updateSettings } = buildUseCase({ instanceExists: false })

    const result = await useCase.execute({
      characterId: "char-1",
      settings: {
        provider: "openai-compatible",
        providerInstanceId: "missing-instance",
        model: "gpt-4o",
        temperature: 0.5,
      },
    })

    expect(result.warnings).toContain("PROVIDER_INSTANCE_NOT_FOUND")
    const update = updateSettings.execute.mock.calls[0][1]
    expect(update).not.toHaveProperty("provider")
    expect(update).not.toHaveProperty("providerInstanceId")
    expect(update).not.toHaveProperty("model")
    expect(update).toHaveProperty("temperature", 0.5)
  })

  it("applies the provider when the instance exists", async () => {
    const { useCase, updateSettings } = buildUseCase({ instanceExists: true })

    const result = await useCase.execute({
      characterId: "char-1",
      settings: {
        provider: "openai-compatible",
        providerInstanceId: "inst-1",
        model: "gpt-4o",
      },
    })

    expect(result.warnings).toEqual([])
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        provider: "openai-compatible",
        providerInstanceId: "inst-1",
        model: "gpt-4o",
        force: true,
      }),
    )
  })

  it("warns about unsupported providers without touching them", async () => {
    const { useCase, updateSettings } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: { provider: "something-else", model: "x" },
    })

    expect(result.warnings).toContain("PROVIDER_UNSUPPORTED")
    expect(updateSettings.execute.mock.calls[0][1]).not.toHaveProperty("provider")
  })

  it("warns when the character has no conversations", async () => {
    const updateSettings = buildUpdateSettings()
    const useCase = new ApplySettingsTemplateUseCase(
      buildCharacterRepo(),
      {
        list: async () => [],
        listByCharacterId: async () => [],
        listByCharacterIds: async () => [],
        existsByAssetId: async () => false,
      } as unknown as ConversationRepository,
      buildProviderInstances(true),
      updateSettings.useCase,
      buildAssetRepository(),
      { store: vi.fn() } as unknown as CharacterAssetWriter,
    )

    const result = await useCase.execute({
      characterId: "char-1",
      settings: { temperature: 0.3 },
    })

    expect(result).toEqual({ applied: 0, warnings: ["NO_CONVERSATIONS"] })
    expect(updateSettings.execute).not.toHaveBeenCalled()
  })

  it("throws when the character does not exist", async () => {
    const { useCase } = buildUseCase({ characterExists: false })

    await expect(
      useCase.execute({ characterId: "missing", settings: { temperature: 0.3 } }),
    ).rejects.toThrow("not found")
  })

  it("recrea la imagen personalizada que viaja en la plantilla", async () => {
    const { useCase, updateSettings, store } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: { temperature: 0.5, customProfileImageAssetId: "asset-old" },
      image: { assetId: "asset-old", mimeType: "image/png", base64: "aGk=" },
    })

    expect(store.store).toHaveBeenCalledWith(
      expect.objectContaining({
        characterId: "char-1",
        mimeType: "image/png",
      }),
    )
    expect(updateSettings.execute).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ customProfileImageAssetId: "asset-new" }),
    )
    expect(result.warnings).toEqual([])
  })

  it("reutiliza la imagen local si la plantilla solo trae el id", async () => {
    const { useCase, updateSettings, store } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: { customProfileImageAssetId: "asset-local" },
    })

    expect(store.store).not.toHaveBeenCalled()
    expect(updateSettings.execute).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ customProfileImageAssetId: "asset-local" }),
    )
    expect(result.warnings).toEqual([])
  })

  it("avisa y omite la imagen si no se puede resolver", async () => {
    const { useCase, updateSettings } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: { customProfileImageAssetId: "missing-asset" },
    })

    expect(result.warnings).toContain("CUSTOM_IMAGE_NOT_FOUND")
    expect(updateSettings.execute.mock.calls[0][1]).not.toHaveProperty(
      "customProfileImageAssetId",
    )
  })

  it("quita la imagen personalizada cuando la plantilla la deja vacía", async () => {
    const { useCase, updateSettings } = buildUseCase()

    await useCase.execute({
      characterId: "char-1",
      settings: { customProfileImageAssetId: null },
    })

    expect(updateSettings.execute).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ customProfileImageAssetId: null }),
    )
  })

  it("copies the working window when the template matches the target model", async () => {
    const target = buildConversation("conv-1", "ver-1", now, {
      model: "gpt-4o-mini",
      provider: "ollama",
      contextWindow: 8_192,
    })
    const { useCase, updateSettings } = buildUseCase({
      conversations: [target],
    })

    await useCase.execute({
      characterId: "char-1",
      settings: {
        model: "gpt-4o-mini",
        provider: "ollama",
        workingWindow: 5_735,
      },
    })

    expect(updateSettings.execute).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ workingWindow: 5_735 }),
    )
  })

  it("clears the working window when the target has no raw window", async () => {
    const target = buildConversation("conv-1", "ver-1", now, {
      model: "gpt-4o-mini",
      provider: "ollama",
    })
    const { useCase, updateSettings } = buildUseCase({
      conversations: [target],
    })

    await useCase.execute({
      characterId: "char-1",
      settings: {
        model: "gpt-4o-mini",
        provider: "ollama",
        workingWindow: 5_735,
      },
    })

    const update = updateSettings.execute.mock.calls[0][1] as ConversationSettingsUpdate
    expect(update.workingWindow ?? null).toBeNull()
  })

  it("clears the working window when the template changes the model", async () => {
    const target = buildConversation("conv-1", "ver-1", now, {
      model: "gpt-4o-mini",
      provider: "ollama",
    })
    const { useCase, updateSettings } = buildUseCase({
      conversations: [target],
    })

    await useCase.execute({
      characterId: "char-1",
      settings: {
        model: "gpt-4o",
        provider: "ollama",
        workingWindow: 5_735,
      },
    })

    const update = updateSettings.execute.mock.calls[0][1] as ConversationSettingsUpdate
    expect(update.workingWindow ?? null).toBeNull()
  })

  it("copies the context policy and normalizes an invalid one without aborting", async () => {
    const { useCase, updateSettings } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: { contextPolicy: "deep", temperature: 0.4 },
    })

    expect(result.applied).toBe(2)
    expect(result.warnings).toEqual([])
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({ contextPolicy: "deep", temperature: 0.4 }),
    )

    updateSettings.execute.mockClear()
    const invalid = await useCase.execute({
      characterId: "char-1",
      settings: { contextPolicy: "turbo" as never, temperature: 0.4 },
    })

    expect(invalid.applied).toBe(2)
    expect(invalid.warnings).toEqual([])
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({ contextPolicy: "balanced", temperature: 0.4 }),
    )
  })

  it("copies the context overrides and explicit flag from a template", async () => {
    const { useCase, updateSettings } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: {
        memoryOverride: 1000,
        summaryOutputOverride: null,
        summaryMemoryOverride: 0,
        compactionThreshold: 85,
        compactionThresholdExplicit: true,
        temperature: 0.5,
      },
    })

    expect(result.warnings).toEqual([])
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        memoryOverride: 1000,
        summaryOutputOverride: null,
        summaryMemoryOverride: 0,
        compactionThreshold: 85,
        compactionThresholdExplicit: true,
        temperature: 0.5,
      }),
    )
  })

  it("derives and canonicalizes the explicit flag when the template omits it or sends false", async () => {
    const { useCase, updateSettings } = buildUseCase()

    await useCase.execute({
      characterId: "char-1",
      settings: { compactionThreshold: 85 },
    })
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        compactionThreshold: 85,
        compactionThresholdExplicit: true,
      }),
    )

    updateSettings.execute.mockClear()
    await useCase.execute({
      characterId: "char-1",
      settings: { compactionThreshold: 80 },
    })
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        compactionThreshold: 80,
        compactionThresholdExplicit: false,
      }),
    )

    updateSettings.execute.mockClear()
    await useCase.execute({
      characterId: "char-1",
      settings: { compactionThreshold: 85, compactionThresholdExplicit: false },
    })
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        compactionThreshold: 80,
        compactionThresholdExplicit: false,
      }),
    )
  })

  it("clamps invalid overrides in the template without aborting the apply", async () => {
    const { useCase, updateSettings } = buildUseCase()

    const result = await useCase.execute({
      characterId: "char-1",
      settings: {
        memoryOverride: 9999,
        summaryOutputOverride: 5000,
        summaryMemoryOverride: -5,
        temperature: 0.4,
      },
    })

    expect(result.applied).toBe(2)
    expect(result.warnings).toEqual([])
    expect(updateSettings.execute.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        memoryOverride: 8192,
        summaryOutputOverride: 4096,
        summaryMemoryOverride: 0,
        temperature: 0.4,
      }),
    )
  })
})
