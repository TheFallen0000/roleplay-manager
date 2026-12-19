import type {
  CharacterExport,
  ExportConversation,
  ExportConversationImage,
  ExportSection,
  ExportSettings,
} from "@workspace/shared/types/export"
import {
  DEFAULT_EXPORT_SETTINGS,
  EXPORT_KIND,
  EXPORT_SCHEMA_VERSION,
  EXPORT_SECTION_PARENTS,
} from "@workspace/shared/types/export"
import type { MessageDTO } from "@workspace/shared/types/message"
import type { MemoryDTO } from "@workspace/shared/types/memory"
import type { SummaryDTO } from "@workspace/shared/types/summary"

import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import type {
  CharacterAssetRepository,
  CharacterAssetStorage,
} from "../../../domain/ports/character-asset.repository"
import type { LorebookRepository } from "../../../domain/ports/lorebook.repository"
import type { CharacterVersion } from "../../../domain/entities/character-version.entity"
import type { Conversation } from "../../../domain/entities/conversation.entity"
import type { Message } from "../../../domain/entities/message.entity"
import type { Memory } from "../../../domain/entities/memory.entity"
import type { Summary } from "../../../domain/entities/summary.entity"
import { CharacterNotFoundError, DomainError } from "../../../domain/errors"
import { findCharacterConversations } from "../conversation/find-character-conversations"
import { toLorebookDTO } from "./lorebook/lorebook.mapper"
import { toCharacterVersionDTO } from "./character-version.mapper"

export interface ExportCharacterInput {
  characterId: string
  sections: ExportSection[]
  includeProfileImageBase64?: boolean
}

export class ExportCharacterUseCase {
  constructor(
    private readonly characterRepository: CharacterRepository,
    private readonly conversationRepository: ConversationRepository,
    private readonly messageRepository: MessageRepository,
    private readonly memoryRepository: MemoryRepository,
    private readonly summaryRepository: SummaryRepository,
    private readonly assetRepository: CharacterAssetRepository,
    private readonly assetStorage: CharacterAssetStorage,
    private readonly lorebookRepository?: LorebookRepository,
  ) {}

  async execute(input: ExportCharacterInput): Promise<CharacterExport> {
    const selected = new Set(input.sections)
    this.validateHierarchy(selected)

    const result = await this.characterRepository.findById(input.characterId)
    if (!result) {
      throw new CharacterNotFoundError(input.characterId)
    }
    const { character, currentVersion } = result

    const exportData: CharacterExport = {
      schemaVersion: EXPORT_SCHEMA_VERSION,
      kind: EXPORT_KIND,
      exportedAt: new Date().toISOString(),
      character: {
        id: character.id,
        name: character.name,
        createdAt: character.createdAt.toISOString(),
        updatedAt: character.updatedAt.toISOString(),
      },
    }

    // Conversations need the character definition to be importable again.
    if (selected.has("definition") || selected.has("conversations")) {
      exportData.definition = toCharacterVersionDTO(currentVersion)
    }

    if (selected.has("lorebook") && this.lorebookRepository) {
      const found = await this.lorebookRepository.findByCharacterId(
        input.characterId,
      )
      if (found) {
        exportData.lorebook = toLorebookDTO(found.book, found.entries)
      }
    }

    if (selected.has("versions")) {
      const versions = await this.characterRepository.findVersionsByCharacterId(
        input.characterId,
      )
      exportData.versions = versions.map((version) =>
        toCharacterVersionDTO(version),
      )
    }

    if (selected.has("profileImage")) {
      const profileImage = await this.buildProfileImage(
        currentVersion,
        input.includeProfileImageBase64 ?? true,
      )
      if (profileImage) {
        exportData.profileImage = profileImage
      }
    }

    const needsConversations =
      selected.has("conversations") || selected.has("standaloneSettings")

    const characterConversations = needsConversations
      ? await findCharacterConversations(
          this.conversationRepository,
          input.characterId,
        )
      : []

    if (selected.has("conversations")) {
      exportData.conversations = await this.buildConversations(
        characterConversations,
        selected,
      )
    }

    if (selected.has("conversations.images")) {
      exportData.conversationImages =
        await this.buildConversationImages(characterConversations)
    }

    if (selected.has("standaloneSettings")) {
      const source = characterConversations[0]
      exportData.standaloneSettings = source
        ? {
            ...toSettings(source),
            customProfileImageAssetId: source.customProfileImageAssetId,
          }
        : { ...DEFAULT_EXPORT_SETTINGS }

      // The custom chat image also travels as base64 so applying the template on
      // another installation can recreate the asset the template points to.
      const templateImage = source?.customProfileImageAssetId
        ? await this.readAssetBase64(source.customProfileImageAssetId)
        : null
      if (templateImage) {
        exportData.standaloneSettingsImage = templateImage
      }
    }

    return exportData
  }

  private validateHierarchy(selected: Set<ExportSection>): void {
    for (const [child, parent] of Object.entries(EXPORT_SECTION_PARENTS)) {
      if (selected.has(child as ExportSection) && !selected.has(parent)) {
        throw new DomainError(
          "INVALID_EXPORT_SELECTION",
          `Export section '${child}' requires '${parent}'.`,
        )
      }
    }
  }

  private async buildConversations(
    conversations: Conversation[],
    selected: Set<ExportSection>,
  ): Promise<ExportConversation[]> {
    const exported: ExportConversation[] = []

    for (const conversation of conversations) {
      const item: ExportConversation = {
        id: conversation.id,
        title: conversation.title,
        versionId: conversation.versionId,
        createdAt: conversation.createdAt.toISOString(),
        updatedAt: conversation.updatedAt.toISOString(),
      }

      if (selected.has("conversations.settings")) {
        item.settings = toSettings(conversation)
      }

      if (selected.has("conversations.images")) {
        item.customProfileImageAssetId = conversation.customProfileImageAssetId
        item.backgroundImageAssetId = conversation.backgroundImageAssetId
        item.backgroundFit = conversation.backgroundFit
        item.backgroundScrim = conversation.backgroundScrim
      }

      if (selected.has("conversations.messages")) {
        const messages = await this.messageRepository.findByConversationId(
          conversation.id,
        )
        item.messages = messages.map(toMessageDTO)
      }

      if (selected.has("conversations.memories")) {
        const memories = await this.memoryRepository.findByConversationId(
          conversation.id,
        )
        item.memories = memories.map(toMemoryDTO)
      }

      if (selected.has("conversations.summaries")) {
        const summaries = await this.summaryRepository.findByConversationId(
          conversation.id,
        )
        item.summaries = summaries.map(toSummaryDTO)
      }

      exported.push(item)
    }

    return exported
  }

  /**
   * Exports each conversation-scoped image once, even when several branches
   * share it. Conversations reference them by id.
   */
  private async buildConversationImages(
    conversations: Conversation[],
  ): Promise<ExportConversationImage[]> {
    const assetIds = new Set<string>()
    for (const conversation of conversations) {
      if (conversation.customProfileImageAssetId) {
        assetIds.add(conversation.customProfileImageAssetId)
      }
      if (conversation.backgroundImageAssetId) {
        assetIds.add(conversation.backgroundImageAssetId)
      }
    }

    const images: ExportConversationImage[] = []
    for (const assetId of assetIds) {
      const image = await this.readAssetBase64(assetId)
      if (image) {
        images.push(image)
      }
    }

    return images
  }

  /** Reads an asset's bytes as base64, ready to travel inside an export. */
  private async readAssetBase64(
    assetId: string,
  ): Promise<ExportConversationImage | null> {
    const asset = await this.assetRepository.findById(assetId)
    if (!asset) return null

    const stream = await this.assetStorage.read(
      asset.characterId,
      asset.id,
      asset.extension,
    )
    const chunks: Buffer[] = []
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk))
    }

    return {
      assetId,
      mimeType: asset.mimeType,
      base64: Buffer.concat(chunks).toString("base64"),
    }
  }

  private async buildProfileImage(
    version: CharacterVersion,
    includeBase64: boolean,
  ): Promise<CharacterExport["profileImage"] | null> {
    const assetId = version.profileImageAssetId
    if (!assetId) return null

    if (!includeBase64) {
      const asset = await this.assetRepository.findById(assetId)
      return asset ? { assetId, mimeType: asset.mimeType } : null
    }

    return this.readAssetBase64(assetId)
  }
}

function toSettings(conversation: Conversation): ExportSettings {
  return {
    model: conversation.model,
    provider: conversation.provider,
    providerInstanceId: conversation.providerInstanceId,
    recentMessageCount: conversation.recentMessageCount,
    summaryFrequency: conversation.summaryFrequency,
    contextWindow: conversation.contextWindow,
    workingWindow: conversation.workingWindow,
    compactionThreshold: conversation.compactionThreshold,
    compactionThresholdExplicit: conversation.compactionThresholdExplicit,
    memoryOverride: conversation.memoryOverride,
    summaryOutputOverride: conversation.summaryOutputOverride,
    summaryMemoryOverride: conversation.summaryMemoryOverride,
    contextPolicy: conversation.contextPolicy,
    temperature: conversation.temperature,
    maxTokens: conversation.maxTokens,
    topP: conversation.topP,
    frequencyPenalty: conversation.frequencyPenalty,
    presencePenalty: conversation.presencePenalty,
    stopSequences: conversation.stopSequences,
    memoryProposalMode: conversation.memoryProposalMode,
    memoryDecayMode: conversation.memoryDecayMode,
    memoryDecayThreshold: conversation.memoryDecayThreshold,
    memoryDecayAgeThreshold: conversation.memoryDecayAgeThreshold,
    memoryDecaySpeed: conversation.memoryDecaySpeed,
    messageStyle: conversation.messageStyle,
    characterDialogueColor: conversation.characterDialogueColor,
    userDialogueColor: conversation.userDialogueColor,
    customProfileImageAssetId: conversation.customProfileImageAssetId,
  }
}

function toMessageDTO(m: Message): MessageDTO {
  return {
    id: m.id,
    conversationId: m.conversationId,
    role: m.role,
    content: m.content,
    position: m.position,
    alternatives: m.alternatives,
    alternativesCursor: m.alternativesCursor,
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
  }
}

function toMemoryDTO(m: Memory): MemoryDTO {
  return {
    id: m.id,
    conversationId: m.conversationId,
    actor: m.actor,
    title: m.title,
    description: m.description,
    priority: m.priority,
    type: m.type,
    createdBy: m.createdBy,
    updatedBy: m.updatedBy,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  }
}

function toSummaryDTO(s: Summary): SummaryDTO {
  return {
    id: s.id,
    conversationId: s.conversationId,
    content: s.content,
    firstMessageId: s.firstMessageId,
    lastMessageId: s.lastMessageId,
    model: s.model,
    provider: s.provider,
    createdAt: s.createdAt.toISOString(),
    editedAt: s.editedAt?.toISOString() ?? null,
  }
}
