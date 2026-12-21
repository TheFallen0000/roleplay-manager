import { and, eq, inArray, isNull, sql } from "drizzle-orm"

import type { EmbeddingTarget } from "../../../../../domain/ports/embedding.repository"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingRepository,
  MessageEmbeddingStatus,
  MessageEmbeddingWrite,
} from "../../../../../domain/ports/message-embedding.repository"
import type { Database } from "../../../../config/database"
import { messages } from "../schema"
import { messageEmbeddings } from "../schema/message-embeddings.schema"

type MessageEmbeddingRow = typeof messageEmbeddings.$inferSelect

/** Raw content length proxy for index eligibility (mirrors the SQL scope). */
const MIN_MESSAGE_LENGTH = 32

const toRecord = (row: MessageEmbeddingRow): MessageEmbeddingRecord => ({
  messageId: row.messageId,
  chunkIndex: row.chunkIndex,
  conversationId: row.conversationId,
  startOffset: row.startOffset,
  endOffset: row.endOffset,
  provider: row.provider,
  model: row.model,
  dimension: row.dimension,
  vector: fromBuffer(row.vector),
  textHash: row.textHash,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

/** Explicit little-endian encoding; SQLite BLOBs are byte arrays. */
const toBuffer = (vector: Float32Array): Buffer => {
  const buffer = Buffer.alloc(vector.length * 4)
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  for (let index = 0; index < vector.length; index += 1) {
    view.setFloat32(index * 4, vector[index] ?? 0, true)
  }
  return buffer
}

const fromBuffer = (buffer: Buffer): Float32Array => {
  const length = Math.floor(buffer.byteLength / 4)
  const vector = new Float32Array(length)
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  for (let index = 0; index < length; index += 1) {
    vector[index] = view.getFloat32(index * 4, true)
  }
  return vector
}

const targetMatch = (target: EmbeddingTarget) =>
  and(
    eq(messageEmbeddings.provider, target.provider),
    eq(messageEmbeddings.model, target.model),
    eq(messageEmbeddings.dimension, target.dimension as number),
  )

const inScope = (conversationId: string | null) =>
  and(
    sql`length(${messages.content}) >= ${MIN_MESSAGE_LENGTH}`,
    conversationId === null
      ? undefined
      : eq(messages.conversationId, conversationId),
  )

export class DrizzleMessageEmbeddingRepository
  implements MessageEmbeddingRepository
{
  constructor(private readonly db: Database) {}

  async replaceForMessage(
    messageId: string,
    records: MessageEmbeddingWrite[],
  ): Promise<void> {
    const now = new Date()
    this.db.transaction((tx) => {
      tx.delete(messageEmbeddings)
        .where(eq(messageEmbeddings.messageId, messageId))
        .run()

      if (records.length === 0) return

      tx.insert(messageEmbeddings)
        .values(
          records.map((record) => ({
            messageId,
            chunkIndex: record.chunkIndex,
            conversationId: record.conversationId,
            startOffset: record.startOffset,
            endOffset: record.endOffset,
            provider: record.provider,
            model: record.model,
            dimension: record.dimension,
            vector: toBuffer(record.vector),
            textHash: record.textHash,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .run()
    })
  }

  async findByMessageIds(
    messageIds: string[],
  ): Promise<MessageEmbeddingRecord[]> {
    if (messageIds.length === 0) return []
    const rows = await this.db
      .select()
      .from(messageEmbeddings)
      .where(inArray(messageEmbeddings.messageId, messageIds))
      .orderBy(messageEmbeddings.messageId, messageEmbeddings.chunkIndex)
    return rows.map(toRecord)
  }

  async listMissingMessagesForConversation(
    conversationId: string,
    target: EmbeddingTarget,
  ): Promise<string[]> {
    const scope = inScope(conversationId)

    if (target.dimension === null) {
      const rows = await this.db
        .select({ id: messages.id })
        .from(messages)
        .where(scope)
        .orderBy(messages.position, messages.id)
      return rows.map((row) => row.id)
    }

    const rows = await this.db
      .select({ id: messages.id })
      .from(messages)
      .leftJoin(
        messageEmbeddings,
        and(
          eq(messageEmbeddings.messageId, messages.id),
          targetMatch(target),
        ),
      )
      .where(and(scope, isNull(messageEmbeddings.messageId)))
      .orderBy(messages.position, messages.id)
    return rows.map((row) => row.id)
  }

  async findChunksForConversation(
    conversationId: string,
    target: EmbeddingTarget,
  ): Promise<MessageEmbeddingRecord[]> {
    if (target.dimension === null) return []
    const rows = await this.db
      .select()
      .from(messageEmbeddings)
      .where(
        and(
          eq(messageEmbeddings.conversationId, conversationId),
          targetMatch(target),
        ),
      )
      .orderBy(messageEmbeddings.messageId, messageEmbeddings.chunkIndex)
    return rows.map(toRecord)
  }

  async countStatus(
    conversationId: string,
    target: EmbeddingTarget,
  ): Promise<MessageEmbeddingStatus> {
    return this.countByScope(conversationId, target)
  }

  async countStatusGlobal(
    target: EmbeddingTarget,
  ): Promise<MessageEmbeddingStatus> {
    return this.countByScope(null, target)
  }

  /**
   * Single aggregate query. A message counts as indexed when any chunk matches
   * provider/model/dimension; `text_hash` staleness is the reindex's concern.
   */
  private async countByScope(
    conversationId: string | null,
    target: EmbeddingTarget,
  ): Promise<MessageEmbeddingStatus> {
    const scope = inScope(conversationId)

    if (target.dimension === null) {
      const [row] = await this.db
        .select({ total: sql<number>`count(*)` })
        .from(messages)
        .where(scope)
      const total = Number(row?.total ?? 0)
      return { indexedMessages: 0, missingMessages: total }
    }

    const [row] = await this.db
      .select({
        total: sql<number>`count(distinct ${messages.id})`,
        indexed: sql<number>`count(distinct case when ${messageEmbeddings.provider} = ${target.provider}
          and ${messageEmbeddings.model} = ${target.model}
          and ${messageEmbeddings.dimension} = ${target.dimension as number}
          then ${messages.id} end)`,
      })
      .from(messages)
      .leftJoin(
        messageEmbeddings,
        eq(messageEmbeddings.messageId, messages.id),
      )
      .where(scope)

    const total = Number(row?.total ?? 0)
    const indexed = Number(row?.indexed ?? 0)
    return { indexedMessages: indexed, missingMessages: total - indexed }
  }

  async deleteByMessageIds(messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return
    await this.db
      .delete(messageEmbeddings)
      .where(inArray(messageEmbeddings.messageId, messageIds))
  }
}
