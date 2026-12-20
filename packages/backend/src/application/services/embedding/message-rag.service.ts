import { createHash } from "node:crypto"

import {
  MESSAGE_RAG_VERSION,
  chunkMessageText,
} from "@workspace/shared/lib/message-rag"

import type { Message } from "../../../domain/entities/message.entity"
import type { Logger } from "../../../domain/ports/logger.port"
import type {
  MessageEmbeddingRepository,
  MessageEmbeddingWrite,
} from "../../../domain/ports/message-embedding.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"

import type { EmbeddingRuntimeConfig } from "./embedding-config"
import type { EmbeddingRetryProfile } from "./embedding-retry"
import type { MemoryEmbeddingService } from "./memory-embedding.service"

export interface MessageRagServiceDeps {
  repository: MessageEmbeddingRepository
  embeddingService: MemoryEmbeddingService
  messageRepository: Pick<MessageRepository, "findById" | "findByIds">
  logger?: Logger
}

export interface EmbedMessageInput {
  message: Message
  config: EmbeddingRuntimeConfig
}

export interface EmbedMessageOptions {
  profile?: EmbeddingRetryProfile
  shouldStop?: () => boolean
}

export interface BackfillMessagesInput {
  messages: Message[]
  config: EmbeddingRuntimeConfig
  limit?: number
}

/**
 * Produces and persists derived message chunk vectors.
 *
 * Only the displayed message content after stripping OOC is embedded, and the
 * write is conditional: the message is re-read in bulk and discarded when it
 * was deleted or its displayed content changed while the provider was running.
 */
export class MessageRagService {
  constructor(private readonly deps: MessageRagServiceDeps) {}

  /** Versioned hash of a chunk so a future chunker change invalidates rows. */
  textHash(chunkText: string): string {
    return createHash("sha256")
      .update(`${MESSAGE_RAG_VERSION}\n${chunkText}`)
      .digest("hex")
  }

  async embedMessage(
    input: EmbedMessageInput,
    options: EmbedMessageOptions = {},
  ): Promise<MessageEmbeddingWrite[] | null> {
    const { message, config } = input
    const displayedContent = message.content
    const chunks = chunkMessageText(displayedContent)
    if (chunks.length === 0) {
      // Clear any chunks from an earlier version so an edit to empty/OOC-only
      // text does not keep stale derived vectors around.
      try {
        await this.deps.repository.replaceForMessage(message.id, [])
      } catch (error) {
        this.deps.logger?.warn("Message RAG write skipped", {
          provider: config.provider,
          model: config.model,
          errorClass: error instanceof Error ? error.name : "Error",
        })
        return null
      }
      return []
    }

    let embedded: Awaited<
      ReturnType<MemoryEmbeddingService["embedTexts"]>
    >
    try {
      embedded = await this.deps.embeddingService.embedTexts(
        {
          texts: chunks.map((chunk) => chunk.text),
          config,
        },
        {
          ...(options.profile ? { profile: options.profile } : {}),
          ...(options.shouldStop ? { shouldStop: options.shouldStop } : {}),
        },
      )
    } catch (error) {
      this.logSkipped(config, chunks.length, error)
      return null
    }
    if (!embedded) {
      this.deps.logger?.warn("Message RAG embedding unavailable", {
        provider: config.provider,
        model: config.model,
        chunkCount: chunks.length,
      })
      return null
    }
    if (embedded.vectors.length !== chunks.length) {
      this.deps.logger?.warn("Message RAG embedding response rejected", {
        provider: config.provider,
        model: config.model,
        chunkCount: chunks.length,
        vectorCount: embedded.vectors.length,
      })
      return null
    }

    const dimension =
      config.dimension ?? embedded.dimension ?? embedded.vectors[0]?.length ?? 0
    if (dimension <= 0) return null

    const writes: MessageEmbeddingWrite[] = []
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index]!
      const vector = embedded.vectors[index]
      if (!vector) return null
      if (vector.length !== dimension) {
        this.deps.logger?.warn("Message RAG vector dimension mismatch", {
          provider: config.provider,
          model: config.model,
          position: chunk.start,
          dimension,
          vectorDimension: vector.length,
        })
        return null
      }
      writes.push({
        messageId: message.id,
        chunkIndex: index,
        conversationId: message.conversationId,
        startOffset: chunk.start,
        endOffset: chunk.end,
        provider: config.provider,
        model: config.model,
        dimension,
        vector,
        textHash: this.textHash(chunk.text),
      })
    }

    try {
      // Drop the vectors if the message was edited, cycled or deleted while the
      // provider was computing them: `text_hash` in retrieval stays the last
      // line of defense.
      const current = await this.deps.messageRepository.findByIds([message.id])
      const latest = current.find((candidate) => candidate.id === message.id)
      if (!latest || latest.content !== displayedContent) return null
      await this.deps.repository.replaceForMessage(message.id, writes)
    } catch (error) {
      this.deps.logger?.warn("Message RAG write skipped", {
        provider: config.provider,
        model: config.model,
        errorClass: error instanceof Error ? error.name : "Error",
      })
      return null
    }

    return writes
  }

  async backfillMessages(input: BackfillMessagesInput): Promise<number> {
    const { messages, config, limit } = input
    const bounded =
      limit === undefined
        ? messages
        : messages.slice(0, Math.max(0, Math.floor(limit)))
    let processed = 0
    for (const message of bounded) {
      try {
        await this.embedMessage({ message, config })
      } catch {
        // Best effort: a single message never aborts the bounded backfill.
      }
      processed += 1
    }
    return processed
  }

  private logSkipped(
    config: EmbeddingRuntimeConfig,
    chunkCount: number,
    error: unknown,
  ): void {
    this.deps.logger?.warn("Message RAG embedding failed", {
      provider: config.provider,
      model: config.model,
      chunkCount,
      errorClass: error instanceof Error ? error.name : "Error",
    })
  }
}
