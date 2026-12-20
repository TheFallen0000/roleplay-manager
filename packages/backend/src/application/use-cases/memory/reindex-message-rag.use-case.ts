import {
  clampMessageRagRemoteLimit,
  chunkMessageText,
} from "@workspace/shared/lib/message-rag"
import type {
  EmbeddingTargetLocality,
  ReindexMessageRagResultDTO,
} from "@workspace/shared/types/embedding"

import type { Message } from "../../../domain/entities/message.entity"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { EmbeddingTarget } from "../../../domain/ports/embedding.repository"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingRepository,
} from "../../../domain/ports/message-embedding.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"

import type { EmbeddingRuntimeConfig } from "../../services/embedding/embedding-config"
import {
  EMBEDDING_SETTINGS_KEYS,
  resolveEmbeddingConfig,
} from "../../services/embedding/embedding-config"
import type { MessageRagService } from "../../services/embedding/message-rag.service"

const BATCH_SIZE = 32
const MIN_MESSAGE_LENGTH = 32

export interface ReindexMessageRagDeps {
  conversationRepository: ConversationRepository
  messageRepository: MessageRepository
  messageEmbeddingRepository: MessageEmbeddingRepository
  messageRagService: Pick<MessageRagService, "embedMessage" | "textHash">
  settings: SettingsRepository
  /** Injectable reader; defaults to the settings-backed resolver. */
  resolveConfig?: () => Promise<EmbeddingRuntimeConfig | null>
  resolveLocality?: (
    config: EmbeddingRuntimeConfig,
  ) => Promise<EmbeddingTargetLocality | null>
  resolveRemoteLimit?: () => Promise<number>
}

export interface ReindexMessageRagOptions {
  /** Cumulative counters after every batch. */
  onProgress?: (progress: { indexed: number; failed: number }) => void
  /** Checked between batches; a true value stops the run early. */
  shouldStop?: () => boolean
}

/**
 * Global message RAG reindex. It walks every conversation, re-embeds messages
 * without a usable chunk set for the active target and messages whose stored
 * `text_hash` no longer matches the current chunks, in batches of 32 messages.
 * Counters are messages, failures never abort the run and a remote target caps
 * the number of processed messages per run.
 */
export class ReindexMessageRagUseCase {
  constructor(private readonly deps: ReindexMessageRagDeps) {}

  async execute(
    options: ReindexMessageRagOptions = {},
  ): Promise<ReindexMessageRagResultDTO> {
    const config = this.deps.resolveConfig
      ? await this.deps.resolveConfig()
      : await this.defaultResolveConfig()

    const conversations = await this.deps.conversationRepository.list()
    if (!config) {
      let missing = 0
      for (const conversation of conversations) {
        const messages = await this.deps.messageRepository.findByConversationId(
          conversation.id,
        )
        missing += messages.filter(
          (message) => message.rawContent.length >= MIN_MESSAGE_LENGTH,
        ).length
      }
      return { indexed: 0, missing, failed: 0 }
    }

    const locality = this.deps.resolveLocality
      ? await this.deps.resolveLocality(config)
      : null
    const remoteLimit =
      locality === "remote" && this.deps.resolveRemoteLimit
        ? clampMessageRagRemoteLimit(await this.deps.resolveRemoteLimit())
        : null

    const result: ReindexMessageRagResultDTO = {
      indexed: 0,
      missing: 0,
      failed: 0,
    }
    const resolvedIds = new Set<string>()
    let dimension = config.dimension
    let stopped = false
    let limitReached = false

    for (const conversation of conversations) {
      if (stopped) break
      const messages = await this.deps.messageRepository.findByConversationId(
        conversation.id,
      )
      if (messages.length === 0) continue

      const target: EmbeddingTarget = {
        provider: config.provider,
        model: config.model,
        dimension,
      }
      const missingIds = new Set(
        await this.deps.messageEmbeddingRepository.listMissingMessagesForConversation(
          conversation.id,
          target,
        ),
      )
      const rows = await this.deps.messageEmbeddingRepository.findByMessageIds(
        messages.map((message) => message.id),
      )
      const staleIds = this.findStaleIds(messages, rows, target)
      const candidates = messages.filter(
        (message) => missingIds.has(message.id) || staleIds.has(message.id),
      )

      let cursor = 0
      while (cursor < candidates.length) {
        if (options.shouldStop?.()) {
          stopped = true
          break
        }

        let batchSize = Math.min(BATCH_SIZE, candidates.length - cursor)
        if (remoteLimit !== null) {
          const processed = result.indexed + result.failed
          if (processed >= remoteLimit) {
            limitReached = true
            stopped = true
            break
          }
          batchSize = Math.min(batchSize, remoteLimit - processed)
        }

        const batch = candidates.slice(cursor, cursor + batchSize)
        cursor += batchSize

        for (const message of batch) {
          try {
            const writes = await this.deps.messageRagService.embedMessage(
              {
                message,
                config: { ...config, dimension },
              },
              {
                profile: "reindex",
                ...(options.shouldStop
                  ? { shouldStop: options.shouldStop }
                  : {}),
              },
            )
            if (writes === null) {
              result.failed += 1
            } else if (writes.length === 0) {
              resolvedIds.add(message.id)
            } else {
              result.indexed += 1
              if (dimension === null) {
                const first = writes[0]
                if (first) {
                  dimension = first.dimension
                  await this.deps.settings.set(
                    EMBEDDING_SETTINGS_KEYS.dimension,
                    String(dimension),
                  )
                }
              }
            }
          } catch {
            result.failed += 1
          }
        }

        options.onProgress?.({
          indexed: result.indexed,
          failed: result.failed,
        })
      }
    }

    const status = await this.deps.messageEmbeddingRepository.countStatusGlobal({
      provider: config.provider,
      model: config.model,
      dimension,
    })
    // In-scope SQL rows cannot tell zero-chunk messages apart; the messages
    // resolved during this run are no longer pending.
    result.missing = Math.max(0, status.missingMessages - resolvedIds.size)
    if (remoteLimit !== null) {
      result.limitReached = limitReached
    }

    return result
  }

  private findStaleIds(
    messages: Message[],
    rows: MessageEmbeddingRecord[],
    target: EmbeddingTarget,
  ): Set<string> {
    if (target.dimension === null) return new Set()
    const rowsByMessage = new Map<string, MessageEmbeddingRecord[]>()
    for (const row of rows) {
      if (!matchesTarget(row, target)) continue
      const list = rowsByMessage.get(row.messageId) ?? []
      list.push(row)
      rowsByMessage.set(row.messageId, list)
    }

    const stale = new Set<string>()
    for (const message of messages) {
      const stored = rowsByMessage.get(message.id)
      if (!stored || stored.length === 0) continue
      const chunks = chunkMessageText(message.content)
      const expectedHashes = new Map(
        chunks.map((chunk, index) => [
          index,
          this.deps.messageRagService.textHash(chunk.text),
        ]),
      )
      const valid =
        stored.length === chunks.length &&
        stored.every(
          (row) => expectedHashes.get(row.chunkIndex) === row.textHash,
        )
      if (!valid) stale.add(message.id)
    }
    return stale
  }

  private async defaultResolveConfig(): Promise<EmbeddingRuntimeConfig | null> {
    return resolveEmbeddingConfig(this.deps.settings)
  }
}

const matchesTarget = (
  row: MessageEmbeddingRecord,
  target: EmbeddingTarget,
): boolean =>
  target.dimension !== null &&
  row.provider === target.provider &&
  row.model === target.model &&
  row.dimension === target.dimension
