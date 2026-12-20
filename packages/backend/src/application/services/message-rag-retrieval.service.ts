import { createHash } from "node:crypto"

import {
  MESSAGE_RAG_BUDGET,
  MESSAGE_RAG_CANDIDATE_CAP,
  MESSAGE_RAG_THRESHOLD,
  MESSAGE_RAG_VERSION,
} from "@workspace/shared/lib/message-rag"
import { parseOoc } from "@workspace/shared/lib/ooc-parser"
import { estimateTextTokens } from "@workspace/shared/lib/token-estimate"
import { translate, type Locale } from "@workspace/shared/i18n"
import type {
  ContextManifestDTO,
  MessageRagSelectionDTO,
  MessageRagSelectionReason,
} from "@workspace/shared/types/context"

import type { Conversation } from "../../domain/entities/conversation.entity"
import type { Message } from "../../domain/entities/message.entity"
import type { Summary } from "../../domain/entities/summary.entity"
import type { Logger } from "../../domain/ports/logger.port"
import type {
  MessageEmbeddingRecord,
  MessageEmbeddingRepository,
} from "../../domain/ports/message-embedding.repository"
import type { MessageRepository } from "../../domain/ports/message.repository"
import type { RecalledMessageExcerpt } from "../../domain/value-objects/prompt-context"
import { normalizeMemoryText } from "../../lib/memory-text"

import type { EmbeddingRuntimeConfig } from "./embedding/embedding-config"
import type { MemoryEmbeddingService } from "./embedding/memory-embedding.service"
import type { MessageRagService } from "./embedding/message-rag.service"

export interface MessageRagRetrievalInput {
  conversation: Conversation
  summary: Summary | null
  /** Active messages already in the prompt (after the summary boundary). */
  messages: Message[]
  pendingMessages: Message[]
  excludeMessageId: string | null
  embedding: EmbeddingRuntimeConfig | null
  countText?: (text: string) => number
}

export interface MessageRagRetrievalResult {
  excerpts: RecalledMessageExcerpt[]
  selection: MessageRagSelectionDTO[]
  tokens: number
  budget: number
}

export interface MessageRagRetrievalDeps {
  messageEmbeddingRepository: MessageEmbeddingRepository
  messageRepository: Pick<MessageRepository, "findByIds" | "findByConversationId">
  embeddingService: Pick<MemoryEmbeddingService, "embedQuery">
  messageRagService?: Pick<MessageRagService, "backfillMessages">
  logger?: Logger
  isEnabled?: () => Promise<boolean> | boolean
}

const QUERY_DEADLINE_MS = 1_000
const MIN_QUERY_CHARS = 8
const BACKFILL_BATCH_LIMIT = 32
const RENDER_LOCALES: Locale[] = ["en", "es"]

interface EvaluatedChunk {
  message: Message
  row: MessageEmbeddingRecord
  text: string
  score: number
  stale: boolean
  duplicate: boolean
}

interface ClassifiedChunk extends EvaluatedChunk {
  reason: MessageRagSelectionReason
  eligible: boolean
}

/**
 * Retrieval over derived message chunks for history that is no longer in the
 * prompt. Every failure path resolves to `null` so the prompt stays identical
 * to the baseline when the message RAG is unavailable.
 */
export class MessageRagRetrievalService {
  constructor(private readonly deps: MessageRagRetrievalDeps) {}

  async retrieve(
    input: MessageRagRetrievalInput,
  ): Promise<MessageRagRetrievalResult | null> {
    const config = input.embedding
    if (!config || config.dimension === null) return null
    if (this.deps.isEnabled && !(await this.isEnabled())) return null

    const query = resolveQueryText(input)
    if (query.trim().length < MIN_QUERY_CHARS) return null

    let queryPromise: Promise<Float32Array | null>
    try {
      queryPromise = this.deps.embeddingService.embedQuery({
        text: query,
        config,
      })
    } catch {
      return null
    }
    const queryVector = await withDeadline(queryPromise, QUERY_DEADLINE_MS)
    if (!queryVector) return null

    const dimension = config.dimension
    const excludedIds = new Set<string>([
      ...input.messages.map((message) => message.id),
      ...input.pendingMessages.map((message) => message.id),
      ...(input.excludeMessageId ? [input.excludeMessageId] : []),
    ])

    try {
      const rows =
        await this.deps.messageEmbeddingRepository.findChunksForConversation(
          input.conversation.id,
          {
            provider: config.provider,
            model: config.model,
            dimension,
          },
        )
      const candidateRows = rows.filter(
        (row) => !excludedIds.has(row.messageId),
      )
      if (candidateRows.length === 0) {
        await this.scheduleBackfill(input, config, excludedIds)
        return null
      }

      const messageIds = [
        ...new Set(candidateRows.map((row) => row.messageId)),
      ]
      const messages = await this.deps.messageRepository.findByIds(messageIds)
      const messagesById = new Map(
        messages.map((message) => [message.id, message]),
      )
      const evaluated = evaluateChunks({
        rows: candidateRows,
        messagesById,
        queryVector,
        config,
        dimension,
        summary: input.summary,
      })
      if (evaluated.length === 0) return null

      evaluated.sort(compareEvaluated)
      const seenMessages = new Set<string>()
      const selected: EvaluatedChunk[] = []
      for (const entry of evaluated.slice(0, MESSAGE_RAG_CANDIDATE_CAP)) {
        if (seenMessages.has(entry.message.id)) continue
        seenMessages.add(entry.message.id)
        selected.push(entry)
      }

      const budget = resolveMessageRagBudget(input.conversation)
      const countText = input.countText ?? estimateTextTokens
      const selection: MessageRagSelectionDTO[] = []
      const included: EvaluatedChunk[] = []

      for (const entry of selected) {
        const classified = classifyChunk(entry)
        if (!classified.eligible) {
          selection.push(
            toSelectionDTO(classified, false, classified.reason),
          )
          continue
        }
        const nextIncluded = [...included, classified]
        const tokens = renderRecalledTokens(nextIncluded, countText)
        if (tokens <= budget) {
          included.push(classified)
          selection.push(toSelectionDTO(classified, true, "semantic"))
        } else {
          selection.push(toSelectionDTO(classified, false, "budget"))
        }
      }

      const excerpts: RecalledMessageExcerpt[] = included.map((entry) => ({
        messageId: entry.message.id,
        position: entry.message.position,
        role: entry.message.role,
        chunkIndex: entry.row.chunkIndex,
        text: entry.text,
        score: entry.score,
      }))

      return {
        excerpts,
        selection,
        tokens: renderRecalledTokens(included, countText),
        budget,
      }
    } catch (error) {
      this.deps.logger?.warn("Message RAG retrieval failed", {
        provider: config.provider,
        model: config.model,
        errorClass: error instanceof Error ? error.name : "Error",
      })
      return null
    }
  }

  private async isEnabled(): Promise<boolean> {
    try {
      return Boolean(await this.deps.isEnabled?.())
    } catch {
      return false
    }
  }

  private async scheduleBackfill(
    input: MessageRagRetrievalInput,
    config: EmbeddingRuntimeConfig,
    excludedIds: ReadonlySet<string>,
  ): Promise<void> {
    const service = this.deps.messageRagService
    if (!service) return
    try {
      const persisted = await this.deps.messageRepository.findByConversationId(
        input.conversation.id,
      )
      const candidates = persisted
        .filter((message) => !excludedIds.has(message.id))
        .slice(0, BACKFILL_BATCH_LIMIT)
      if (candidates.length === 0) return
      const promise = service.backfillMessages({
        messages: candidates,
        config,
      })
      if (promise && typeof promise.catch === "function") {
        void promise.catch(() => {})
      }
    } catch (error) {
      this.deps.logger?.warn("Message RAG lazy backfill skipped", {
        provider: config.provider,
        model: config.model,
        errorClass: error instanceof Error ? error.name : "Error",
      })
    }
  }
}

const resolveQueryText = (input: MessageRagRetrievalInput): string => {
  const pendingText = input.pendingMessages
    .filter((message) => message.role === "user")
    .map((message) => message.content)
    .join(" ")
  if (pendingText.trim().length > 0) return pendingText
  for (let index = input.messages.length - 1; index >= 0; index -= 1) {
    const message = input.messages[index]
    if (message?.role === "user") return message.content
  }
  return ""
}

const withDeadline = <T>(
  promise: Promise<T>,
  deadlineMs: number,
): Promise<T | null> =>
  new Promise<T | null>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(null)
    }, deadlineMs)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(null)
      },
    )
  })

const hashChunk = (text: string): string =>
  createHash("sha256")
    .update(`${MESSAGE_RAG_VERSION}\n${text}`)
    .digest("hex")

const normalizeForDuplicate = (value: string): string =>
  normalizeMemoryText(value)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()

const evaluateChunks = (params: {
  rows: MessageEmbeddingRecord[]
  messagesById: ReadonlyMap<string, Message>
  queryVector: Float32Array
  config: EmbeddingRuntimeConfig
  dimension: number
  summary: Summary | null
}): EvaluatedChunk[] => {
  const summaryText = params.summary
    ? normalizeForDuplicate(params.summary.content)
    : ""
  const evaluated: EvaluatedChunk[] = []

  for (const row of params.rows) {
    const message = params.messagesById.get(row.messageId)
    if (!message) continue
    const clean = parseOoc(message.content).cleanedContent
    const offsetsValid =
      Number.isInteger(row.startOffset) &&
      Number.isInteger(row.endOffset) &&
      row.startOffset >= 0 &&
      row.endOffset > row.startOffset &&
      row.endOffset <= clean.length
    const text = offsetsValid
      ? clean.slice(row.startOffset, row.endOffset)
      : ""
    const targetMatches =
      row.provider === params.config.provider &&
      row.model === params.config.model &&
      row.dimension === params.dimension &&
      row.vector.length === params.dimension
    const stale =
      !offsetsValid ||
      !targetMatches ||
      row.textHash !== hashChunk(text)
    const score = stale
      ? 0
      : roundScore(
          clampCosine(cosineSimilarity(params.queryVector, row.vector)),
        )
    const normalizedChunk = text ? normalizeForDuplicate(text) : ""
    const duplicate =
      !stale &&
      summaryText.length > 0 &&
      normalizedChunk.length > 0 &&
      summaryText.includes(normalizedChunk)

    evaluated.push({
      message,
      row,
      text,
      score,
      stale,
      duplicate,
    })
  }

  return evaluated
}

const classifyChunk = (entry: EvaluatedChunk): ClassifiedChunk => {
  if (entry.stale) {
    return { ...entry, reason: "stale", eligible: false }
  }
  if (entry.duplicate) {
    return { ...entry, reason: "duplicate", eligible: false }
  }
  if (entry.score < MESSAGE_RAG_THRESHOLD) {
    return { ...entry, reason: "below-threshold", eligible: false }
  }
  return { ...entry, reason: "semantic", eligible: true }
}

const toSelectionDTO = (
  entry: EvaluatedChunk,
  included: boolean,
  reason: MessageRagSelectionReason,
): MessageRagSelectionDTO => ({
  messageId: entry.message.id,
  position: entry.message.position,
  chunkIndex: entry.row.chunkIndex,
  included,
  score: entry.score,
  reason,
})

const compareEvaluated = (
  left: EvaluatedChunk,
  right: EvaluatedChunk,
): number => {
  if (right.score !== left.score) return right.score - left.score
  const leftId = left.message.id
  const rightId = right.message.id
  if (leftId !== rightId) return leftId < rightId ? -1 : 1
  return left.row.chunkIndex - right.row.chunkIndex
}

const resolveMessageRagBudget = (conversation: Conversation): number => {
  const window = conversation.contextWindow
  if (window === null || !Number.isFinite(window) || window <= 0) {
    return MESSAGE_RAG_BUDGET.fallback
  }
  const scaled = Math.floor(window * MESSAGE_RAG_BUDGET.ratio)
  return Math.min(
    MESSAGE_RAG_BUDGET.max,
    Math.max(MESSAGE_RAG_BUDGET.min, scaled),
  )
}

const renderRecalledTokens = (
  excerpts: readonly { text: string }[],
  countText: (text: string) => number,
): number => {
  if (excerpts.length === 0) return 0
  return Math.max(
    ...RENDER_LOCALES.map((locale) =>
      countText(renderRecalledSection(excerpts, locale)),
    ),
  )
}

const renderRecalledSection = (
  excerpts: readonly { text: string }[],
  locale: Locale,
): string => {
  const parts = [
    "",
    translate(locale, "prompt.recalled"),
    translate(locale, "prompt.messageRagHint"),
  ]
  for (const excerpt of excerpts) {
    parts.push(
      translate(locale, "prompt.messageRagLine", { text: excerpt.text }),
    )
  }
  return parts.join("\n")
}

const roundScore = (value: number): number => Math.round(value * 1000) / 1000

const clampCosine = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0

const cosineSimilarity = (
  left: ArrayLike<number>,
  right: ArrayLike<number>,
): number => {
  const length = Math.min(left.length, right.length)
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return dot / Math.sqrt(leftNorm * rightNorm)
}

export type MessageRagManifest = NonNullable<ContextManifestDTO["messageRag"]>
