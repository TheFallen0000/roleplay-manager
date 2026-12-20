import type { MessageDTO } from "@workspace/shared/types/message"

import { Message } from "../../../domain/entities/message.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import {
  ConversationNotFoundError,
  MessageNotFoundError,
} from "../../../domain/errors"
import { normalizeUserContent } from "../../../lib/reply-format"

export interface EditMessageInput {
  conversationId: string
  messageId: string
  content: string
}

export class EditMessageUseCase {
  constructor(
    private readonly conversationRepository: ConversationRepository,
    private readonly messageRepository: MessageRepository,
    private readonly onMessageChanged?: (message: Message) => void,
  ) {}

  async execute(input: EditMessageInput): Promise<MessageDTO> {
    const conversation = await this.conversationRepository.findById(
      input.conversationId,
    )
    if (!conversation) {
      throw new ConversationNotFoundError(input.conversationId)
    }

    const message = await this.messageRepository.findById(input.messageId)
    if (!message) {
      throw new MessageNotFoundError(input.messageId)
    }

    const updated = message.withContent(normalizeUserContent(input.content))
    await this.messageRepository.update(updated)
    notifyMessageChanged(this.onMessageChanged, updated)

    return toMessageDTO(updated)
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
