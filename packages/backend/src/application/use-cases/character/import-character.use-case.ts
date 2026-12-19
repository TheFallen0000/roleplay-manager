import { v7 as randomUUIDv7 } from "uuid"

import type { CharacterSummary, CharacterVersionDTO } from "@workspace/shared/types/character"
import type { CharacterAssetUsage } from "@workspace/shared/types/image"
import type {
  CharacterExport,
  ExportConversation,
  ExportSettings,
} from "@workspace/shared/types/export"
import {
  DEFAULT_EXPORT_SETTINGS,
  EXPORT_KIND,
  EXPORT_SCHEMA_VERSION,
} from "@workspace/shared/types/export"
import { normalizeDialogueColor } from "@workspace/shared/lib/dialogue-color"
import { normalizeMessageStyle } from "@workspace/shared/lib/message-style"
import {
  clampCompactionThreshold,
  DEFAULT_COMPACTION_THRESHOLD,
} from "@workspace/shared/lib/compaction"
import { canonicalizeCompactionExplicit } from "@workspace/shared/lib/context-policy"
import { isSafeWorkingWindow } from "@workspace/shared/lib/context-window"
import {
  clampContextWindow,
  clampOutputTokens,
} from "@workspace/shared/lib/inference"
import { Character } from "../../../domain/entities/character.entity"
import { CharacterVersion } from "../../../domain/entities/character-version.entity"
import { CharacterCard } from "../../../domain/entities/character-card.entity"
import { Lorebook } from "../../../domain/entities/lorebook.entity"
import { LorebookEntry } from "../../../domain/entities/lorebook-entry.entity"
import { Conversation } from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import { Memory } from "../../../domain/entities/memory.entity"
import { Summary } from "../../../domain/entities/summary.entity"
import type {
  CharacterRepository,
  CreateCharacterLorebook,
} from "../../../domain/ports/character.repository"
import type { LorebookRepository } from "../../../domain/ports/lorebook.repository"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import { DomainError } from "../../../domain/errors"
import type { CharacterAssetWriter } from "../../services/store-character-asset.service"

export interface ImportCharacterInput {
  payload: CharacterExport
}

export class ImportCharacterUseCase {
  constructor(
    private readonly characterRepository: CharacterRepository,
    private readonly conversationRepository: ConversationRepository,
    private readonly messageRepository: MessageRepository,
    private readonly memoryRepository: MemoryRepository,
    private readonly summaryRepository: SummaryRepository,
    private readonly storeCharacterAsset: CharacterAssetWriter,
    _lorebookRepository?: LorebookRepository,
  ) {}

  async execute(input: ImportCharacterInput): Promise<CharacterSummary> {
    const { payload } = input
    this.validatePayload(payload)

    const exportedVersions = this.resolveVersions(payload)
    const now = new Date()
    const characterId = randomUUIDv7()

    const character = Character.create({
      id: characterId,
      name: payload.character.name,
      createdAt: now,
      updatedAt: now,
    })

    const createdVersions: CharacterVersion[] = []
    const newIdByOldVersionId = new Map<string, string>()

    exportedVersions.forEach((exported, index) => {
      const versionId = randomUUIDv7()
      newIdByOldVersionId.set(exported.id, versionId)
      createdVersions.push(
        CharacterVersion.create({
          id: versionId,
          characterId,
          name: exported.name,
          subtitle: exported.subtitle,
          profileImageAssetId: null,
          description: exported.description,
          instructions: exported.instructions,
          greeting: exported.greeting,
          versionNumber: exported.versionNumber > 0 ? exported.versionNumber : index + 1,
          createdAt: this.parseDate(exported.createdAt, now),
          cards: (exported.cards ?? []).map((card, cardIndex) =>
            CharacterCard.create({
              id: randomUUIDv7(),
              versionId,
              title: card.title,
              content: card.content,
              position: cardIndex,
              active: card.active ?? true,
            }),
          ),
          personality: exported.personality ?? null,
          scenario: exported.scenario ?? null,
          mesExample: exported.mesExample ?? null,
          alternateGreetings: exported.alternateGreetings ?? [],
          creatorNotes: exported.creatorNotes ?? null,
          tags: exported.tags ?? [],
          creator: exported.creator ?? null,
          cardCharacterVersion: exported.cardCharacterVersion ?? null,
          gender: exported.gender ?? null,
          pronouns: exported.pronouns ?? null,
          tagline: exported.tagline ?? null,
          systemPrompt: exported.systemPrompt ?? null,
          postHistoryInstructions: exported.postHistoryInstructions ?? null,
          extensions: exported.extensions ?? null,
          unknownFields: exported.unknownFields ?? null,
          unknownRootFields: exported.unknownRootFields ?? null,
        }),
      )
    })

    const currentVersion = createdVersions[createdVersions.length - 1]
    const lorebook = this.buildLorebook(payload, characterId, now)

    const created = await this.characterRepository.createWithFirstVersion(
      character,
      createdVersions[0],
      lorebook ?? undefined,
    )
    const lorebookVersionId = created.lorebookVersion?.id ?? null
    for (const version of createdVersions.slice(1)) {
      await this.characterRepository.saveVersion(
        version.withLorebookVersionId(lorebookVersionId),
      )
    }

    const profileImageAssetId = await this.importProfileImage(
      characterId,
      currentVersion,
      payload,
      now,
    )

    const newIdByOldAssetId = await this.importConversationImages(
      characterId,
      payload,
      now,
    )

    if (payload.conversations && payload.conversations.length > 0) {
      await this.importConversations(
        newIdByOldVersionId,
        currentVersion.id,
        payload.conversations,
        now,
        newIdByOldAssetId,
      )
    }

    return {
      id: character.id,
      name: character.name,
      subtitle: currentVersion.subtitle,
      profileImageAssetId,
      versionNumber: currentVersion.versionNumber,
      createdAt: character.createdAt.toISOString(),
      updatedAt: character.updatedAt.toISOString(),
    }
  }

  private buildLorebook(
    payload: CharacterExport,
    characterId: string,
    now: Date,
  ): CreateCharacterLorebook | null {
    const dto = payload.lorebook
    if (!payload.definition || !dto) return null

    const bookId = randomUUIDv7()
    const book = Lorebook.create({
      id: bookId,
      characterId,
      name: dto.name,
      description: dto.description,
      scanDepth: dto.scanDepth,
      tokenBudget: dto.tokenBudget,
      recursiveScanning: dto.recursiveScanning,
      extensions: dto.extensions,
      unknownFields: dto.unknownFields,
      createdAt: now,
      updatedAt: now,
    })

    const entries = (dto.entries ?? []).map((entry, index) =>
      LorebookEntry.create({
        id: randomUUIDv7(),
        lorebookId: bookId,
        name: entry.name,
        sourceId: entry.sourceId,
        keys: entry.keys ?? [],
        secondaryKeys: entry.secondaryKeys ?? [],
        comment: entry.comment,
        content: entry.content ?? "",
        constant: entry.constant ?? false,
        selective: entry.selective ?? false,
        selectiveLogic: entry.selectiveLogic ?? 0,
        insertionOrder: entry.insertionOrder ?? 100,
        position: entry.position ?? "after_char",
        rawPosition: entry.rawPosition ?? null,
        priority: entry.priority ?? 0,
        enabled: entry.enabled ?? true,
        caseSensitive: entry.caseSensitive ?? false,
        wholeWords: entry.wholeWords ?? false,
        order: entry.order ?? index,
        extensions: entry.extensions,
        unknownFields: entry.unknownFields,
        createdAt: now,
        updatedAt: now,
      }),
    )

    return { book, entries }
  }

  private validatePayload(payload: CharacterExport): void {
    if (!payload || typeof payload !== "object") {
      throw invalid("El archivo no es un JSON válido.")
    }
    if (payload.kind !== EXPORT_KIND) {
      throw invalid(
        "El archivo no es una exportación de personaje (kind distinto de 'character-export').",
      )
    }
    if (payload.schemaVersion !== EXPORT_SCHEMA_VERSION) {
      throw invalid(
        `Versión de esquema no soportada (${payload.schemaVersion ?? "desconocida"}). Se esperaba ${EXPORT_SCHEMA_VERSION}.`,
      )
    }
    if (!payload.character?.name?.trim()) {
      throw invalid("El archivo no incluye el nombre del personaje.")
    }
    if (this.resolveVersions(payload).length === 0) {
      throw invalid(
        "El archivo no contiene la definición del personaje (ni 'definition' ni 'versions').",
      )
    }
  }

  private resolveVersions(payload: CharacterExport): CharacterVersionDTO[] {
    if (payload.versions && payload.versions.length > 0) {
      return [...payload.versions].sort((a, b) => a.versionNumber - b.versionNumber)
    }
    if (payload.definition) {
      return [payload.definition]
    }
    return []
  }

  private async importProfileImage(
    characterId: string,
    currentVersion: CharacterVersion,
    payload: CharacterExport,
    now: Date,
  ): Promise<string | null> {
    const profileImage = payload.profileImage
    if (!profileImage?.base64) return null

    const data = Buffer.from(profileImage.base64, "base64")
    let asset
    try {
      asset = await this.storeCharacterAsset.store({
        characterId,
        mimeType: profileImage.mimeType,
        data,
        createdAt: now,
      })
    } catch (error) {
      if (error instanceof DomainError) throw invalid(error.message)
      throw error
    }
    await this.characterRepository.updateProfileImageAssetId(
      currentVersion.id,
      asset.id,
    )

    return asset.id
  }

  /**
   * Recreates each unique conversation image once and returns the old → new id
   * map used to remap every conversation (branches share the same asset).
   */
  private async importConversationImages(
    characterId: string,
    payload: CharacterExport,
    now: Date,
  ): Promise<Map<string, string>> {
    const images = payload.conversationImages ?? []
    const newIdByOldAssetId = new Map<string, string>()
    if (images.length === 0) return newIdByOldAssetId

    const profileIds = new Set<string>()
    const backgroundIds = new Set<string>()
    for (const conversation of payload.conversations ?? []) {
      const custom =
        conversation.customProfileImageAssetId ??
        conversation.settings?.customProfileImageAssetId ??
        null
      if (custom) profileIds.add(custom)
      if (conversation.backgroundImageAssetId) {
        backgroundIds.add(conversation.backgroundImageAssetId)
      }
    }

    for (const image of images) {
      const usages: CharacterAssetUsage[] = []
      if (profileIds.has(image.assetId)) usages.push("profile")
      if (backgroundIds.has(image.assetId)) usages.push("background")
      if (usages.length === 0) usages.push("profile")

      let asset
      try {
        asset = await this.storeCharacterAsset.store({
          characterId,
          mimeType: image.mimeType,
          data: Buffer.from(image.base64, "base64"),
          createdAt: now,
          usage: usages,
        })
      } catch (error) {
        if (error instanceof DomainError) throw invalid(error.message)
        throw error
      }
      newIdByOldAssetId.set(image.assetId, asset.id)
    }

    return newIdByOldAssetId
  }

  private async importConversations(
    newIdByOldVersionId: Map<string, string>,
    fallbackVersionId: string,
    conversations: ExportConversation[],
    now: Date,
    newIdByOldAssetId: Map<string, string>,
  ): Promise<void> {
    const messageIdByOldMessageId = new Map<string, string>()
    const remapAssetId = (assetId: string | null): string | null =>
      assetId ? (newIdByOldAssetId.get(assetId) ?? null) : null

    for (const exported of conversations) {
      const conversationId = randomUUIDv7()
      const settings: ExportSettings & { customProfileImageAssetId?: string | null } =
        exported.settings ?? DEFAULT_EXPORT_SETTINGS

      // Legacy exports kept the custom image id inside `settings`.
      const customProfileImageAssetId = remapAssetId(
        exported.customProfileImageAssetId ??
          settings.customProfileImageAssetId ??
          null,
      )
      const backgroundImageAssetId = remapAssetId(
        exported.backgroundImageAssetId ?? null,
      )

      const importedContextWindow = clampContextWindow(settings.contextWindow)
      const importedMaxTokens = clampOutputTokens(settings.maxTokens)
      const importedWindowParams = {
        contextWindow: importedContextWindow,
        workingWindow: settings.workingWindow,
        maxTokens: importedMaxTokens,
      }
      const importedWorkingWindow = isSafeWorkingWindow(importedWindowParams)
        ? importedWindowParams.workingWindow
        : null
      const rawCompactionThreshold = clampCompactionThreshold(
        settings.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD,
      )
      const derivedExplicit =
        settings.compactionThresholdExplicit ??
        rawCompactionThreshold !== DEFAULT_COMPACTION_THRESHOLD
      const canonicalCompaction = canonicalizeCompactionExplicit(
        rawCompactionThreshold,
        derivedExplicit,
      )

      const conversation = Conversation.create({
        id: conversationId,
        versionId: newIdByOldVersionId.get(exported.versionId) ?? fallbackVersionId,
        title: exported.title,
        titleSource: exported.title ? "manual" : null,
        model: settings.model,
        provider: settings.provider,
        providerInstanceId: settings.providerInstanceId,
        recentMessageCount: settings.recentMessageCount,
        summaryFrequency: settings.summaryFrequency,
        contextWindow: importedContextWindow,
        workingWindow: importedWorkingWindow,
        compactionThreshold: canonicalCompaction.threshold,
        compactionThresholdExplicit: canonicalCompaction.explicit,
        memoryOverride: settings.memoryOverride ?? null,
        summaryOutputOverride: settings.summaryOutputOverride ?? null,
        summaryMemoryOverride: settings.summaryMemoryOverride ?? null,
        contextPolicy: settings.contextPolicy,
        temperature: settings.temperature,
        maxTokens: importedMaxTokens,
        topP: settings.topP,
        frequencyPenalty: settings.frequencyPenalty,
        presencePenalty: settings.presencePenalty,
        stopSequences: settings.stopSequences,
        memoryProposalMode: settings.memoryProposalMode,
        customProfileImageAssetId,
        backgroundImageAssetId,
        backgroundFit: exported.backgroundFit ?? "cover",
        backgroundScrim: exported.backgroundScrim ?? 0,
        messageStyle: normalizeMessageStyle(settings.messageStyle),
        characterDialogueColor: normalizeDialogueColor(
          settings.characterDialogueColor,
        ),
        userDialogueColor: normalizeDialogueColor(settings.userDialogueColor),
        memoryDecayMode: settings.memoryDecayMode,
        memoryDecayThreshold: settings.memoryDecayThreshold,
        memoryDecayAgeThreshold: settings.memoryDecayAgeThreshold,
        memoryDecaySpeed: settings.memoryDecaySpeed,
        createdAt: this.parseDate(exported.createdAt, now),
        updatedAt: this.parseDate(exported.updatedAt, now),
      })

      await this.conversationRepository.create(conversation)

      for (const exportedMessage of exported.messages ?? []) {
        const messageId = randomUUIDv7()
        messageIdByOldMessageId.set(exportedMessage.id, messageId)
        await this.messageRepository.create(
          Message.create({
            id: messageId,
            conversationId,
            role: exportedMessage.role,
            content: exportedMessage.content,
            position: exportedMessage.position,
            alternatives: exportedMessage.alternatives ?? [],
            alternativesCursor: 0,
            createdAt: this.parseDate(exportedMessage.createdAt, now),
            editedAt: exportedMessage.editedAt
              ? this.parseDate(exportedMessage.editedAt, now)
              : null,
          }),
        )
      }

      for (const exportedMemory of exported.memories ?? []) {
        await this.memoryRepository.create(
          Memory.create({
            id: randomUUIDv7(),
            conversationId,
            actor: exportedMemory.actor,
            title: exportedMemory.title,
            description: exportedMemory.description,
            priority: exportedMemory.priority,
            // Exports captured before S136 carry no type; they import as facts.
            type: exportedMemory.type ?? "fact",
            createdBy: exportedMemory.createdBy,
            updatedBy: exportedMemory.updatedBy,
            createdAt: this.parseDate(exportedMemory.createdAt, now),
            updatedAt: this.parseDate(exportedMemory.updatedAt, now),
          }),
        )
      }

      for (const exportedSummary of exported.summaries ?? []) {
        const firstMessageId = messageIdByOldMessageId.get(exportedSummary.firstMessageId)
        const lastMessageId = messageIdByOldMessageId.get(exportedSummary.lastMessageId)
        if (!firstMessageId || !lastMessageId) continue
        await this.summaryRepository.create(
          Summary.create({
            id: randomUUIDv7(),
            conversationId,
            content: exportedSummary.content,
            firstMessageId,
            lastMessageId,
            model: exportedSummary.model,
            provider: exportedSummary.provider,
            createdAt: this.parseDate(exportedSummary.createdAt, now),
            editedAt: exportedSummary.editedAt
              ? this.parseDate(exportedSummary.editedAt, now)
              : null,
          }),
        )
      }
    }
  }

  private parseDate(value: string | null | undefined, fallback: Date): Date {
    if (!value) return fallback
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? fallback : date
  }
}

function invalid(message: string): DomainError {
  return new DomainError("INVALID_IMPORT_FILE", message)
}
