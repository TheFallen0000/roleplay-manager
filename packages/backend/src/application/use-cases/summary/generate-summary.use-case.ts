import { v7 as randomUUIDv7 } from "uuid"

import type { SummaryDTO } from "@workspace/shared/types/summary"
import {
  DEFAULT_LOCALE,
  translate,
  type Locale,
  type TranslationParams,
} from "@workspace/shared/i18n"
import { estimateTextTokens } from "@workspace/shared/lib/token-estimate"
import { resolveContextBudget } from "@workspace/shared/lib/context-policy"
import type { SummaryRepository } from "../../../domain/ports/summary.repository"
import type { ConversationRepository } from "../../../domain/ports/conversation.repository"
import type { MessageRepository } from "../../../domain/ports/message.repository"
import type { MessageHistoryRepository } from "../../../domain/ports/message.repository"
import type { CharacterRepository } from "../../../domain/ports/character.repository"
import type { MemoryRepository } from "../../../domain/ports/memory.repository"
import type { ProviderRegistry } from "../../../domain/ports/provider.port"
import type { ProviderPort } from "../../../domain/ports/provider.port"
import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { PlayerCharacterRepository } from "../../../domain/ports/player-character.repository"
import type { Logger } from "../../../domain/ports/logger.port"
import type {
  BoundTokenCounter,
  TokenCounterPort,
} from "../../../domain/ports/token-counter.port"
import type { GetDefaultProviderUseCase } from "../provider/get-default-provider.use-case"
import type { DefaultProviderConfig, ProviderId } from "@workspace/shared/types/provider"
import { Summary } from "../../../domain/entities/summary.entity"
import type { Conversation } from "../../../domain/entities/conversation.entity"
import type { PromptContext, PromptContextMessage } from "../../../domain/value-objects/prompt-context"
import type { Memory } from "../../../domain/entities/memory.entity"
import type { Message } from "../../../domain/entities/message.entity"
import type { EmbeddingRuntimeConfig } from "../../services/embedding/embedding-config"
import {
  selectMemoriesForPrompt,
  type SelectMemoriesResult,
} from "../../services/memory-retrieval.service"
import type { MemoryHybridRetrievalService } from "../../services/memory-hybrid-retrieval.service"

interface GenerateSummaryResult {
  summary: SummaryDTO
  error?: never
}

interface GenerateSummaryError {
  summary?: never
  error: { code: string; message: string }
}

type GenerateSummaryOutput = GenerateSummaryResult | GenerateSummaryError

export interface GenerateSummaryOptions {
  locale?: Locale
  /** Last message included in the summary; manual summaries keep the newest. */
  upToMessageId?: string
  /** Output budget for the summary itself. */
  maxTokens?: number
}

const DEFAULT_SUMMARY_WINDOW = 8_192
const MIN_SUMMARY_BUDGET = 128
const SUMMARY_PROMPT_RESERVE = 1_536
/** Manual summaries leave the newest messages verbatim for the next prompt. */
const MANUAL_KEEP_RECENT_MESSAGES = 2

/**
 * Optional hybrid retrieval so the summary prompt sees the same memory
 * selection as the chat prompt. Without it the summary falls back to the
 * lexical S136 selector.
 */
export interface GenerateSummaryRetrievalDeps {
  memoryHybridRetrieval: MemoryHybridRetrievalService
  resolveEmbeddingConfig: () => Promise<EmbeddingRuntimeConfig | null>
}

/** Optional dependencies grouped so the constructor has no fragile positions. */
export interface GenerateSummaryDeps {
  playerCharacterRepository?: PlayerCharacterRepository | null
  retrieval?: GenerateSummaryRetrievalDeps
  tokenCounter?: TokenCounterPort
}

export class GenerateSummaryUseCase {
  constructor(
    private readonly conversationRepository: ConversationRepository,
    private readonly messageRepository: MessageRepository,
    private readonly messageHistoryRepository: MessageHistoryRepository,
    private readonly characterRepository: CharacterRepository,
    private readonly memoryRepository: MemoryRepository,
    private readonly summaryRepository: SummaryRepository,
    private readonly providerRegistry: ProviderRegistry,
    private readonly getDefaultProvider: GetDefaultProviderUseCase,
    private readonly providerInstanceRepository: ProviderInstanceRepository,
    private readonly logger: Logger,
    private readonly deps: GenerateSummaryDeps = {},
  ) {}

  async execute(
    conversationId: string,
    options: GenerateSummaryOptions = {},
  ): Promise<GenerateSummaryOutput> {
    const locale = options.locale ?? DEFAULT_LOCALE
    const conversation = await this.conversationRepository.findById(conversationId)
    if (!conversation) {
      return { error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found" } }
    }

    const latestSummary = await this.summaryRepository.findLatestByConversationId(conversationId)
    const lastPosition = latestSummary
      ? await this.messageHistoryRepository.findPositionById(latestSummary.lastMessageId)
      : null
    const messagesAfterSummary =
      lastPosition !== null
        ? await this.messageHistoryRepository.findAfterPosition(conversationId, lastPosition)
        : await this.messageRepository.findByConversationId(conversationId)

    const newMessages = this.selectMessages(
      messagesAfterSummary,
      options.upToMessageId,
    )
    if (newMessages.length === 0) {
      const code =
        messagesAfterSummary.length === 0 && !latestSummary
          ? "NO_MESSAGES"
          : "NO_NEW_MESSAGES"
      return {
        error: {
          code,
          message:
            code === "NO_MESSAGES"
              ? "No messages to summarize"
              : "No new messages since last summary",
        },
      }
    }

    const version = await this.characterRepository.findVersionById(conversation.versionId)
    if (!version) {
      return { error: { code: "CHARACTER_VERSION_NOT_FOUND", message: `Version '${conversation.versionId}' not found` } }
    }

    const characterResult = await this.characterRepository.findById(version.characterId)
    if (!characterResult) {
      return { error: { code: "CHARACTER_NOT_FOUND", message: `Character '${version.characterId}' not found` } }
    }

    const memories = await this.memoryRepository.findByConversationId(conversationId)
    const memoryTurns = (
      await this.messageHistoryRepository.findUserMessageTimes(conversationId)
    ).map((createdAt) => ({ role: "user", createdAt }))

    let providerId = conversation.provider as ProviderId | null
    let providerInstanceId = conversation.providerInstanceId
    let resolvedModel = conversation.model
    if (!providerId) {
      const defaultConfig: DefaultProviderConfig = await this.getDefaultProvider.execute()
      providerId = defaultConfig.provider
      providerInstanceId = defaultConfig.providerInstanceId
      resolvedModel ??= defaultConfig.models[providerId as ProviderId] ?? null
    }
    if (!providerId) {
      return { error: { code: "PROVIDER_NOT_CONFIGURED", message: "No provider configured" } }
    }

    let adapter: ProviderPort | null = null
    if (providerInstanceId) {
      const instance = await this.providerInstanceRepository.findById(providerInstanceId)
      if (instance) {
        adapter = this.providerRegistry.createAdapter(instance)
      }
    }
    if (!adapter) {
      adapter = await this.providerRegistry.getAdapter(providerId)
    }
    if (!adapter) {
      return { error: { code: "PROVIDER_NOT_CONFIGURED", message: `Provider '${providerId}' is not configured` } }
    }

    const model = resolvedModel ?? undefined
    const counter = this.deps.tokenCounter?.resolve({
      conversationId,
      provider: providerId,
      model: resolvedModel,
      instanceId: providerInstanceId,
    })
    // The summary is a separate call against the raw model window: the chat
    // working window (already net of its reply) must not shrink it again.
    const plan = resolveContextBudget({
      policy: conversation.contextPolicy,
      contextWindow: conversation.contextWindow,
      workingWindow: null,
      maxTokens: null,
      overrides: {
        memory: conversation.memoryOverride,
        summaryOutput: conversation.summaryOutputOverride,
        summaryMemory: conversation.summaryMemoryOverride,
      },
    })
    const summaryMaxTokens =
      options.maxTokens !== undefined
        ? Math.max(MIN_SUMMARY_BUDGET, options.maxTokens)
        : plan.summaryOutputBudget
    const transcriptBudget = Math.max(
      512,
      (conversation.contextWindow ?? DEFAULT_SUMMARY_WINDOW) -
        summaryMaxTokens -
        SUMMARY_PROMPT_RESERVE,
    )
    const chunks = splitIntoChunks(
      newMessages,
      characterResult.currentVersion.name,
      locale,
      transcriptBudget,
      counter,
    )

    const playerCharacter =
      conversation.playerCharacterId && this.deps.playerCharacterRepository
        ? await this.deps.playerCharacterRepository.findById(
            conversation.playerCharacterId,
          )
        : null
    const mainActors = [
      characterResult.currentVersion.name,
      ...(playerCharacter ? [playerCharacter.name] : []),
    ]
    const promptMemories = await this.selectSummaryMemories({
      conversation,
      memories,
      memoryTurns,
      mainActors,
      pendingMessage: lastUserMessageContent(newMessages),
      budget: plan.summaryMemoryBudget,
      ...(counter ? { countText: (text: string) => counter.countText(text) } : {}),
    })
    let summaryContent = latestSummary?.content
    for (const chunk of chunks) {
      const context = this.buildSummaryContext({
        newMessages: chunk,
        previousSummaryContent: summaryContent,
        memories: promptMemories,
        characterName: characterResult.currentVersion.name,
        locale,
      })
      const streamed = await this.streamSummary(
        adapter,
        context,
        conversation,
        model,
        summaryMaxTokens,
        conversationId,
      )
      if ("error" in streamed) return streamed
      summaryContent = streamed.content
    }

    const trimmed = summaryContent?.trim()
    if (!trimmed) {
      return { error: { code: "EMPTY_SUMMARY", message: "Generated summary is empty" } }
    }

    const firstMessageId = latestSummary?.firstMessageId ?? newMessages[0].id
    const lastMessageId = newMessages[newMessages.length - 1].id

    const summary = Summary.create({
      id: randomUUIDv7(),
      conversationId,
      content: trimmed,
      firstMessageId,
      lastMessageId,
      model: model ?? null,
      provider: providerId,
      createdAt: new Date(),
      editedAt: null,
    })

    await this.summaryRepository.create(summary)

    return { summary: toSummaryDTO(summary) }
  }

  private selectMessages(
    messagesAfterSummary: Message[],
    upToMessageId?: string,
  ): Message[] {
    if (upToMessageId) {
      const index = messagesAfterSummary.findIndex(
        (message) => message.id === upToMessageId,
      )
      if (index < 0) return []
      return messagesAfterSummary.slice(0, index + 1)
    }

    if (messagesAfterSummary.length <= MANUAL_KEEP_RECENT_MESSAGES) {
      return []
    }
    return messagesAfterSummary.slice(
      0,
      messagesAfterSummary.length - MANUAL_KEEP_RECENT_MESSAGES,
    )
  }

  private async selectSummaryMemories(params: {
    conversation: Conversation
    memories: Memory[]
    memoryTurns: { role: string; createdAt: Date }[]
    mainActors: string[]
    pendingMessage: string
    budget: number
    countText?: (text: string) => number
  }): Promise<Memory[]> {
    const input = {
      conversation: params.conversation,
      memories: params.memories,
      messages: params.memoryTurns,
      pendingMessage: params.pendingMessage,
      mainActors: params.mainActors,
      budget: params.budget,
      ...(params.countText ? { countText: params.countText } : {}),
    }

    if (!this.deps.retrieval) {
      return selectMemoriesForPrompt(input).memories
    }

    const embedding = await this.deps.retrieval.resolveEmbeddingConfig()
    const result: SelectMemoriesResult =
      await this.deps.retrieval.memoryHybridRetrieval.retrieve({
        ...input,
        embedding,
      })
    return result.memories
  }

  private async streamSummary(
    adapter: ProviderPort,
    context: PromptContext,
    conversation: {
      temperature: number
      topP: number
      frequencyPenalty: number
      presencePenalty: number
      stopSequences: string[]
    },
    model: string | undefined,
    maxTokens: number,
    conversationId: string,
  ): Promise<{ content: string } | GenerateSummaryError> {
    let fullContent = ""
    try {
      for await (const chunk of adapter.generateStreaming(context, {
        model,
        maxTokens,
        temperature: conversation.temperature,
        topP: conversation.topP,
        frequencyPenalty: conversation.frequencyPenalty,
        presencePenalty: conversation.presencePenalty,
        stopSequences: conversation.stopSequences,
      })) {
        fullContent += chunk.content
      }
    } catch (error) {
      this.logger.error("Summary generation streaming failed", error as Error, { conversationId })
      return { error: { code: "STREAMING_FAILED", message: (error as Error).message } }
    }

    if (!fullContent.trim()) {
      return { error: { code: "EMPTY_SUMMARY", message: "Generated summary is empty" } }
    }
    return { content: fullContent }
  }

  private buildSummaryContext(params: {
    newMessages: Message[]
    previousSummaryContent: string | undefined
    memories: Memory[]
    characterName: string
    locale: Locale
  }): PromptContext {
    const {
      newMessages,
      previousSummaryContent,
      memories,
      characterName,
      locale,
    } = params
    const tr = (key: string, values?: TranslationParams) =>
      translate(locale, key, values)

    const systemParts: string[] = [
      tr("summaryPrompt.system"),
      "",
      tr("summaryPrompt.instructions"),
      tr("summaryPrompt.events"),
      tr("summaryPrompt.tone"),
      tr("summaryPrompt.integrate"),
      tr("summaryPrompt.length"),
      tr("summaryPrompt.noMeta"),
      tr("summaryPrompt.language"),
    ]

    if (memories.length > 0) {
      systemParts.push("")
      systemParts.push(tr("summaryPrompt.memory"))
      systemParts.push(tr("summaryPrompt.memoryHint"))
      for (const mem of memories) {
        systemParts.push(
          tr("summaryPrompt.memoryLine", {
            id: mem.id,
            actor: mem.actor,
            title: mem.title,
            description: mem.description,
            priority: mem.priority,
          }),
        )
      }
    }

    const contextMessages: PromptContextMessage[] = []

    if (previousSummaryContent) {
      contextMessages.push({
        role: "user",
        content: tr("summaryPrompt.previousRequest"),
      })
      contextMessages.push({
        role: "assistant",
        content: previousSummaryContent,
      })
    }

    const transcript = newMessages
      .map((m) => {
        const role =
          m.role === "user"
            ? tr("summaryPrompt.userLabel")
            : tr("summaryPrompt.assistantLabel", { name: characterName })
        return `[${role}]: ${m.content}`
      })
      .join("\n\n")

    const firstId = newMessages[0].id
    const lastId = newMessages[newMessages.length - 1].id

    contextMessages.push({
      role: "user",
      content: [
        tr("summaryPrompt.transcriptIntro", { firstId, lastId }),
        tr("summaryPrompt.noRoleplay", { name: characterName }),
        tr("summaryPrompt.onlyTask"),
        "",
        "---",
        "",
        transcript,
        "",
        "---",
        "",
        tr("summaryPrompt.final"),
      ].join("\n"),
    })

    return {
      systemPrompt: systemParts.join("\n"),
      messages: contextMessages,
    }
  }
}

/**
 * Exported for tests.
 *
 * Greedy chunking can be expressed as "the largest prefix that fits both the
 * additive cost and the exact prompt count", because both conditions are
 * monotone in the prefix length. Exponential probing plus binary search finds
 * that prefix in O(k log k) instead of re-counting every growing prefix.
 */
export function splitIntoChunks(
  messages: Message[],
  characterName: string,
  locale: Locale,
  budget: number,
  counter?: BoundTokenCounter,
): Message[][] {
  const tr = (key: string, values?: TranslationParams) =>
    translate(locale, key, values)
  const chunks: Message[][] = []

  const costs = messages.map((message) => {
    const role =
      message.role === "user"
        ? tr("summaryPrompt.userLabel")
        : tr("summaryPrompt.assistantLabel", { name: characterName })
    const text = `[${role}]: ${message.content}`
    return (counter ? counter.countText(text) : estimateTextTokens(text)) + 2
  })
  const cumulative = new Array<number>(messages.length + 1).fill(0)
  for (let index = 0; index < costs.length; index += 1) {
    cumulative[index + 1] = cumulative[index] + costs[index]
  }

  // `end` is exclusive. The summary prompt never sends tools; the exact check
  // measures the whole chunk prompt so the chat template overhead is part of
  // the transcript budget.
  const fits = (start: number, end: number): boolean => {
    if (cumulative[end] - cumulative[start] > budget) return false
    if (!counter) return true
    return (
      counter.countPrompt(
        "",
        messages
          .slice(start, end)
          .map((item) => ({ role: item.role, content: item.content })),
        undefined,
      ) <= budget
    )
  }

  let start = 0
  while (start < messages.length) {
    const remaining = messages.length - start
    // A single message always enters a chunk even if it alone exceeds the
    // budget, matching the previous greedy implementation.
    if (remaining === 1 || !fits(start, start + 1)) {
      chunks.push(messages.slice(start, start + 1))
      start += 1
      continue
    }

    let good = 1
    let step = 1
    while (good + step <= remaining && fits(start, start + good + step)) {
      good += step
      step *= 2
    }

    // The search stopped either because the messages ran out or because the
    // last probe (good + step) failed. A failed probe is already known not to
    // fit, so it is excluded from the binary search; only when the messages ran
    // out is `remaining` still a valid candidate.
    const exhausted = good + step > remaining
    let low = good
    let high = exhausted ? remaining : good + step - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (fits(start, start + mid)) {
        low = mid
      } else {
        high = mid - 1
      }
    }

    chunks.push(messages.slice(start, start + low))
    start += low
  }

  return chunks
}

function lastUserMessageContent(messages: readonly Message[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === "user") return message.content
  }
  return ""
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
