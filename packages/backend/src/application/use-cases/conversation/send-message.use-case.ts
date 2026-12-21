import { v7 as randomUUIDv7 } from "uuid"

import type { MessageDTO } from "@workspace/shared/types/message"
import type { TitleSource } from "@workspace/shared/types/conversation"
import type { ObservedUsage } from "@workspace/shared/types/tokenizer"

import { Message } from "../../../domain/entities/message.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type {
  MessageHistoryRepository,
  MessageRepository,
} from "../../../domain/ports/message.repository"
import type { ChatEngine } from "../../services/chat-engine.service"
import type {
  CompactingEvent,
  ContextWarningEvent,
  StreamChunkEvent,
  StreamErrorEvent,
  SummaryGeneratedEvent,
  TitleGeneratedEvent,
} from "../../services/chat-events"
import type { Logger } from "../../../domain/ports/logger.port"
import type { TokenCalibrationPort } from "../../../domain/ports/token-calibration.port"
import { buildTokenCalibrationKey } from "../../../domain/value-objects/token-calibration-key"
import type { DecayConversationMemoryUseCase } from "../memory/decay-conversation-memory.use-case"
import { normalizeUserContent } from "../../../lib/reply-format"
import { ConversationNotFoundError } from "../../../domain/errors"
import type { Locale } from "@workspace/shared/i18n"

export type {
  CompactingEvent,
  ContextWarningEvent,
  StreamChunkEvent,
  StreamErrorEvent,
  SummaryGeneratedEvent,
  TitleGeneratedEvent,
} from "../../services/chat-events"

export interface SendMessageInput {
  conversationId: string
  content: string
  /** Language of the system prompt (follows the UI language). */
  locale?: Locale
}

export interface SendMessageEvents {
  type: "user-message-saved"
  message: MessageDTO
}

export interface StreamDoneEvent {
  type: "done"
  message: MessageDTO
  title?: string
  titleSource?: TitleSource
  usage?: ObservedUsage
}

export type SendMessageEvent =
  | SendMessageEvents
  | StreamChunkEvent
  | StreamDoneEvent
  | StreamErrorEvent
  | SummaryGeneratedEvent
  | TitleGeneratedEvent
  | CompactingEvent
  | ContextWarningEvent

export interface SendMessageDeps {
  conversationRepository: ConversationRepository
  messageRepository: MessageRepository
  messageHistoryRepository: MessageHistoryRepository
  logger: Logger
  decayMemories: DecayConversationMemoryUseCase
  chatEngine: ChatEngine
  tokenCalibration?: TokenCalibrationPort
  /** Best-effort eager indexing hook; never awaited and never blocking. */
  onMessageChanged?: (message: Message) => void
}

export class SendMessageUseCase {
  constructor(private readonly deps: SendMessageDeps) {}

  async *execute(input: SendMessageInput): AsyncGenerator<SendMessageEvent> {
    const conversation = await this.deps.conversationRepository.findById(
      input.conversationId,
    )
    if (!conversation) {
      throw new ConversationNotFoundError(input.conversationId)
    }

    const maxPosition = await this.deps.messageHistoryRepository.findMaxPosition(
      input.conversationId,
    )
    const nextPosition = maxPosition + 1

    const lastMsg =
      (
        await this.deps.messageHistoryRepository.findRecentByConversationId(
          input.conversationId,
          1,
        )
      ).at(-1) ?? null
    if (lastMsg?.role === "assistant" && lastMsg.alternatives.length > 0) {
      const accepted = lastMsg.accept()
      await this.deps.messageRepository.update(accepted)
    }

    const userMessage = Message.create({
      id: randomUUIDv7(),
      conversationId: input.conversationId,
      role: "user",
      content: normalizeUserContent(input.content),
      position: nextPosition,
      alternatives: [],
      alternativesCursor: 0,
      createdAt: new Date(),
      editedAt: null,
    })
    await this.deps.messageRepository.create(userMessage)
    notifyMessageChanged(this.deps.onMessageChanged, userMessage)

    yield {
      type: "user-message-saved",
      message: toMessageDTO(userMessage),
    }

    const prepared = yield* this.deps.chatEngine.prepareContext({
      conversation,
      pendingMessages: [userMessage],
      locale: input.locale,
    })
    if (!prepared.ok) {
      yield { type: "error", error: prepared.error }
      return
    }

    const reply = yield* this.deps.chatEngine.streamReply({
      conversation,
      context: prepared.context,
      characterVersion: prepared.characterVersion,
      memories: prepared.memories,
      maxTokens: prepared.outputTokens,
      operation: "send",
    })
    if (!reply.ok) {
      yield { type: "error", error: reply.error }
      return
    }

    if (reply.usage && this.deps.tokenCalibration) {
      // Raw estimate: feeding the calibrated one would converge the ratio to √R.
      this.deps.tokenCalibration.record(
        buildTokenCalibrationKey(
          conversation.id,
          conversation.provider ?? "",
          conversation.providerInstanceId,
          conversation.model,
        ),
        reply.usage.promptTokens,
        prepared.rawEstimatedInputTokens ??
          prepared.manifest.estimatedInputTokens,
      )
      this.deps.tokenCalibration.recordUsage(conversation.id, reply.usage)
    }

    const assistantMessage = Message.create({
      id: randomUUIDv7(),
      conversationId: input.conversationId,
      role: "assistant",
      content: reply.content,
      position: nextPosition + 1,
      alternatives: [],
      alternativesCursor: 0,
      createdAt: new Date(),
      editedAt: null,
    })
    await this.deps.messageRepository.create(assistantMessage)
    notifyMessageChanged(this.deps.onMessageChanged, assistantMessage)

    const ensuredTitle = await this.deps.chatEngine.ensureTitle(conversation)
    await this.deps.chatEngine.applyMemoryProposals(
      conversation,
      reply.proposals,
    )

    yield {
      type: "done",
      message: toMessageDTO(assistantMessage),
      title: ensuredTitle?.title,
      titleSource: ensuredTitle?.titleSource,
      ...(reply.usage ? { usage: reply.usage } : {}),
    }

    if (conversation.memoryDecayMode === "silent") {
      try {
        await this.deps.decayMemories.execute({
          conversationId: input.conversationId,
        })
      } catch (error) {
        this.deps.logger.error(
          "Failed to run memory decay sweep",
          error as Error,
          { conversationId: input.conversationId },
        )
      }
    }

    if (prepared.compactionSummary && !ensuredTitle) {
      const refreshedTitle = await this.deps.chatEngine.refreshTitle(
        conversation,
        input.locale,
      )
      if (refreshedTitle) {
        yield {
          type: "title-generated",
          title: refreshedTitle.title,
          titleSource: refreshedTitle.titleSource,
        }
      }
    }
  }
}

function notifyMessageChanged(
  callback: ((message: Message) => void) | undefined,
  message: Message,
): void {
  if (!callback) return
  try {
    const result = callback(message) as unknown
    if (
      result !== null &&
      typeof result === "object" &&
      "catch" in result &&
      typeof (result as { catch?: unknown }).catch === "function"
    ) {
      void (result as Promise<unknown>).catch(() => {})
    }
  } catch {
    // Best-effort indexing must never break the conversation mutation.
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
