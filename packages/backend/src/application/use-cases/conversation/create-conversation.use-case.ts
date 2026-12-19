import { v7 as randomUUIDv7 } from "uuid"

import type { ConversationDetail, CreateConversationInput, CreateConversationResult } from "@workspace/shared/types/conversation"
import type { MessageDTO } from "@workspace/shared/types/message"
import type { DefaultProviderConfig, ProviderStatus } from "@workspace/shared/types/provider"

import { Conversation } from "../../../domain/entities/conversation.entity"
import { Message } from "../../../domain/entities/message.entity"
import type { CharacterVersion } from "../../../domain/entities/character-version.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { CharacterAssetRepository } from "../../../domain/ports/character-asset.repository"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { GetDefaultProviderUseCase } from "../provider/get-default-provider.use-case"
import {
  CharacterNotFoundError,
  CharacterVersionNotFoundError,
  DomainError,
  InvalidVersionForCharacterError,
} from "../../../domain/errors"
import { resolveEffectiveProfileImageAssetId } from "../../../domain/value-objects/effective-profile-image"
import { normalizeUserContent } from "../../../lib/reply-format"

export class CreateConversationUseCase {
  constructor(
    private readonly conversationRepository: ConversationRepository,
    private readonly messageRepository: MessageRepository,
    private readonly characterRepository: CharacterRepository,
    private readonly getDefaultProvider: GetDefaultProviderUseCase,
    private readonly providerInstanceRepository: ProviderInstanceRepository,
    private readonly assetRepository: CharacterAssetRepository,
  ) {}

  async execute(input: CreateConversationInput): Promise<CreateConversationResult> {
    const result = await this.characterRepository.findById(input.characterId)

    if (!result) {
      throw new CharacterNotFoundError(input.characterId)
    }

    const version = input.versionId
      ? await this.resolveVersion(input.versionId, result.character.id)
      : result.currentVersion

    const greetingContent = resolveGreeting(version, input.greetingIndex)

    const now = new Date()
    const conversationId = randomUUIDv7()
    const defaultConfig: DefaultProviderConfig =
      await this.getDefaultProvider.execute()

    const resolvedModel = defaultConfig.provider
      ? (defaultConfig.models[defaultConfig.provider] ?? null)
      : null

    const conversation = Conversation.create({
      id: conversationId,
      versionId: version.id,
      title: null,
      titleSource: null,
      model: resolvedModel,
      provider: defaultConfig.provider,
      providerInstanceId: defaultConfig.providerInstanceId,
      recentMessageCount: 10,
      summaryFrequency: 20,
      contextWindow: null,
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
    })

    const greeting = Message.create({
      id: randomUUIDv7(),
      conversationId,
      role: "assistant",
      content: normalizeUserContent(greetingContent),
      position: 0,
      alternatives: [],
      alternativesCursor: 0,
      createdAt: now,
      editedAt: null,
    })

    await this.conversationRepository.create(conversation)
    await this.messageRepository.create(greeting)

    let defaultProviderStatus: ProviderStatus = "unconfigured"
    let defaultProviderMessage: string | undefined

    if (defaultConfig.provider) {
      if (defaultConfig.providerInstanceId) {
        const instance = await this.providerInstanceRepository.findById(
          defaultConfig.providerInstanceId,
        )
        if (!instance) {
          defaultProviderStatus = "unavailable"
          defaultProviderMessage =
            "La instancia del proveedor por defecto ya no existe."
        } else if (defaultConfig.models[defaultConfig.provider]) {
          defaultProviderStatus = "available"
        } else {
          defaultProviderStatus = "unknown"
        }
      } else if (defaultConfig.models[defaultConfig.provider]) {
        defaultProviderStatus = "available"
      } else {
        defaultProviderStatus = "unknown"
      }
    }

    const conversationDetail: ConversationDetail = {
      id: conversation.id,
      characterId: result.character.id,
      characterName: version.name,
      profileImageAssetId: await resolveEffectiveProfileImageAssetId(
        conversation.customProfileImageAssetId,
        version.profileImageAssetId,
        this.assetRepository,
      ),
      title: conversation.title,
      titleSource: conversation.titleSource,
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
      customProfileImageAssetId: conversation.customProfileImageAssetId,
      backgroundImageAssetId: conversation.backgroundImageAssetId,
      backgroundImageDimensions: null,
      backgroundFit: conversation.backgroundFit,
      backgroundScrim: conversation.backgroundScrim,
      messageStyle: conversation.messageStyle,
      characterDialogueColor: conversation.characterDialogueColor,
      userDialogueColor: conversation.userDialogueColor,
      playerCharacterId: conversation.playerCharacterId,
      memoryDecayMode: conversation.memoryDecayMode,
      memoryDecayThreshold: conversation.memoryDecayThreshold,
      memoryDecayAgeThreshold: conversation.memoryDecayAgeThreshold,
      memoryDecaySpeed: conversation.memoryDecaySpeed,
      createdAt: conversation.createdAt.toISOString(),
      updatedAt: conversation.updatedAt.toISOString(),
      messages: [toMessageDTO(greeting)],
      messagesHasMore: false,
      messagesNextCursor: null,
    }

    return {
      conversation: conversationDetail,
      defaultProviderStatus,
      defaultProviderMessage,
    }
  }

  private async resolveVersion(
    versionId: string,
    characterId: string,
  ) {
    const version = await this.characterRepository.findVersionById(versionId)
    if (!version) {
      throw new CharacterVersionNotFoundError(versionId)
    }
    if (version.characterId !== characterId) {
      throw new InvalidVersionForCharacterError(versionId, characterId)
    }
    return version
  }
}

function resolveGreeting(
  version: CharacterVersion,
  greetingIndex: number | undefined,
): string {
  if (greetingIndex === undefined || greetingIndex === 0) {
    return version.greeting
  }
  const alternate =
    Number.isInteger(greetingIndex) && greetingIndex > 0
      ? version.alternateGreetings[greetingIndex - 1]
      : undefined
  if (alternate === undefined) {
    throw new DomainError(
      "INVALID_GREETING",
      `Invalid greeting index '${greetingIndex}' for character version '${version.id}'.`,
      400,
    )
  }
  return alternate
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
