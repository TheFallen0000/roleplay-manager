import type { MessageDTO } from "@workspace/shared/types/message"
import type { ObservedUsage } from "@workspace/shared/types/tokenizer"

import type { Message } from "../../../domain/entities/message.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { ChatEngine } from "../../services/chat-engine.service"
import type {
  CompactingEvent,
  ContextWarningEvent,
  StreamChunkEvent,
  StreamErrorEvent,
  SummaryGeneratedEvent,
  TitleGeneratedEvent,
} from "../../services/chat-events"
import type { TokenCalibrationPort } from "../../../domain/ports/token-calibration.port"
import { buildTokenCalibrationKey } from "../../../domain/value-objects/token-calibration-key"
import {
  ConversationNotFoundError,
  MessageNotFoundError,
} from "../../../domain/errors"
import type { Locale } from "@workspace/shared/i18n"

export type {
  CompactingEvent,
  ContextWarningEvent,
  StreamChunkEvent,
  StreamErrorEvent,
  SummaryGeneratedEvent,
  TitleGeneratedEvent,
} from "../../services/chat-events"

export interface RegenerateReplyInput {
  conversationId: string
  messageId: string
  /** Language of the system prompt (follows the UI language). */
  locale?: Locale
}

export interface StreamDoneEvent {
  type: "done"
  message: MessageDTO
  usage?: ObservedUsage
}

export type RegenerateReplyEvent =
  | StreamChunkEvent
  | StreamDoneEvent
  | StreamErrorEvent
  | SummaryGeneratedEvent
  | TitleGeneratedEvent
  | CompactingEvent
  | ContextWarningEvent

export interface RegenerateReplyDeps {
  conversationRepository: ConversationRepository
  messageRepository: MessageRepository
  chatEngine: ChatEngine
  tokenCalibration?: TokenCalibrationPort
  /** Best-effort eager indexing hook; never awaited and never blocking. */
  onMessageChanged?: (message: Message) => void
}

export class RegenerateReplyUseCase {
  constructor(private readonly deps: RegenerateReplyDeps) {}

  async *execute(
    input: RegenerateReplyInput,
  ): AsyncGenerator<RegenerateReplyEvent> {
    const conversation = await this.deps.conversationRepository.findById(
      input.conversationId,
    )
    if (!conversation) {
      throw new ConversationNotFoundError(input.conversationId)
    }

    const message = await this.deps.messageRepository.findById(input.messageId)
    if (!message) {
      throw new MessageNotFoundError(input.messageId)
    }
    if (message.role !== "assistant") {
      yield {
        type: "error",
        error: {
          code: "NOT_ASSISTANT_MESSAGE",
          message: "Only assistant messages can be regenerated.",
        },
      }
      return
    }

    const prepared = yield* this.deps.chatEngine.prepareContext({
      conversation,
      excludeMessageId: input.messageId,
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
      operation: "regenerate",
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

    const regenerated = message.regenerate(reply.content)
    await this.deps.messageRepository.update(regenerated)
    notifyMessageChanged(this.deps.onMessageChanged, regenerated)

    await this.deps.chatEngine.applyMemoryProposals(
      conversation,
      reply.proposals,
    )

    yield {
      type: "done",
      message: toMessageDTO(regenerated),
      ...(reply.usage ? { usage: reply.usage } : {}),
    }

    if (prepared.compactionSummary) {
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
