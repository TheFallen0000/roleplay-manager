import type { EmbeddingTarget } from "./embedding.repository"

/**
 * Derived message chunks (S148). The port is persistence-only: it never reads
 * message text and never compares `text_hash`. Eligibility and staleness are
 * resolved by the service and the reindex use case.
 */
export interface MessageEmbeddingRecord {
  messageId: string
  chunkIndex: number
  conversationId: string
  startOffset: number
  endOffset: number
  provider: string
  model: string
  dimension: number
  /** Little-endian Float32Array round-tripped through a BLOB. */
  vector: Float32Array
  textHash: string
  createdAt: Date
  updatedAt: Date
}

export type MessageEmbeddingWrite = Omit<
  MessageEmbeddingRecord,
  "createdAt" | "updatedAt"
>

export interface MessageEmbeddingStatus {
  indexedMessages: number
  missingMessages: number
}

export interface MessageEmbeddingRepository {
  /** Replaces the complete chunk set of a message in one transaction. */
  replaceForMessage(
    messageId: string,
    records: MessageEmbeddingWrite[],
  ): Promise<void>
  findByMessageIds(messageIds: string[]): Promise<MessageEmbeddingRecord[]>
  /**
   * In-scope messages (`length(content) >= 32`) without a chunk matching the
   * active target. A `null` dimension means every in-scope message is missing.
   */
  listMissingMessagesForConversation(
    conversationId: string,
    target: EmbeddingTarget,
  ): Promise<string[]>
  findChunksForConversation(
    conversationId: string,
    target: EmbeddingTarget,
  ): Promise<MessageEmbeddingRecord[]>
  countStatus(
    conversationId: string,
    target: EmbeddingTarget,
  ): Promise<MessageEmbeddingStatus>
  countStatusGlobal(target: EmbeddingTarget): Promise<MessageEmbeddingStatus>
  deleteByMessageIds(messageIds: string[]): Promise<void>
}
