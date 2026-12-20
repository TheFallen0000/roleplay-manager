import type { SummaryDTO } from "@workspace/shared/types/summary"
import type { Locale } from "@workspace/shared/i18n"
import { translate } from "@workspace/shared/i18n"
import {
  resolveContextBudget,
  resolveEffectiveCompaction,
} from "@workspace/shared/lib/context-policy"
import { resolveEffectiveWindow } from "@workspace/shared/lib/context-window"
import type { EffectiveWindow } from "@workspace/shared/lib/context-window"
import {
  estimateContextTokens,
  estimateMessagesTokens,
  estimateTextTokens,
} from "@workspace/shared/lib/token-estimate"

import type { CharacterVersion } from "../../domain/entities/character-version.entity"
import type { Conversation } from "../../domain/entities/conversation.entity"
import type { Memory } from "../../domain/entities/memory.entity"
import type { Message } from "../../domain/entities/message.entity"
import type { Summary } from "../../domain/entities/summary.entity"
import type {
  RecalledMessageExcerpt,
  ToolDefinition,
} from "../../domain/value-objects/prompt-context"
import type { PromptContextBuilder } from "../../domain/ports/prompt-context-builder"
import type { Logger } from "../../domain/ports/logger.port"
import type {
  BoundTokenCounter,
  TokenCounterPort,
} from "../../domain/ports/token-counter.port"
import { buildProposeMemoryChangesTool } from "../../lib/propose-memory-changes.tool"
import type { GenerateSummaryUseCase } from "../use-cases/summary/generate-summary.use-case"
import { Summary as SummaryEntity } from "../../domain/entities/summary.entity"
import { estimateContextWithCounter } from "./estimate-context-with-counter"

export interface ContextCompactionInput {
  conversation: Conversation
  characterVersion: CharacterVersion
  /** Messages after the previous summary boundary, including the pending one. */
  messages: Message[]
  memories: Memory[]
  playerCharacter?: { name: string; description: string }
  latestSummary: Summary | null
  locale?: Locale
  /** Tools sent with the chat prompt; counted by the tokenizer when present. */
  tools?: ToolDefinition[]
  /** Recalled message fragments to fit into the prompt (S148). */
  recalledExcerpts?: RecalledMessageExcerpt[]
}

export interface ContextCompactionOptions {
  /** Manual "compact now" can run even when the context is below threshold. */
  force?: boolean
  /** Manual compaction keeps at most this many recent messages. */
  keepRecentMessages?: number
}

export interface ContextCompactionWarning {
  code:
    | "SUMMARY_FAILED_TRIMMED"
    | "SUMMARY_DROPPED"
    | "CONTEXT_TRIMMED"
    | "OUTPUT_REDUCED"
  message: string
}

export interface ContextCompactionSuccess {
  ok: true
  messages: Message[]
  summary: Summary | null
  compacted: boolean
  summaryGenerated: SummaryDTO | null
  /** Effective reply budget after fitting the context. */
  outputTokens: number
  warning: ContextCompactionWarning | null
  /** Recalled fragments actually kept after trimming. */
  recalledExcerpts?: RecalledMessageExcerpt[]
}

export interface ContextCompactionFailure {
  ok: false
  error: { code: "CONTEXT_TOO_LARGE"; message: string }
}

export type ContextCompactionResult =
  | ContextCompactionSuccess
  | ContextCompactionFailure

const DEFAULT_OUTPUT_RESERVE = 2_048
const MIN_OUTPUT_RESERVE = 256
const MIN_SUMMARY_BUDGET = 128
const MESSAGE_OVERHEAD_TOKENS = 4

/**
 * Keeps the prompt inside the model window before a reply is generated.
 *
 * The context is built with the previous summary plus every unsummarized
 * message. If it exceeds the conversation threshold, the oldest messages are
 * summarized and only the newest messages that fit are kept verbatim. The
 * summary budget is calculated from the real room left after the system prompt,
 * the minimum recent messages and the reply reserve; if the reply reserve is
 * what makes it impossible, it is reduced for this request and the caller gets
 * a warning. When even that fails, old messages are trimmed and, as a last
 * resort, the summary is dropped instead of blocking the conversation.
 */
export class ContextCompactionService {
  constructor(
    private readonly promptContextBuilder: PromptContextBuilder,
    private readonly generateSummary: GenerateSummaryUseCase,
    private readonly logger: Logger,
    private readonly tokenCounter?: TokenCounterPort,
  ) {}

  private resolveCounter(
    conversation: Conversation,
  ): BoundTokenCounter | undefined {
    return this.tokenCounter?.resolve({
      conversationId: conversation.id,
      provider: conversation.provider ?? "",
      model: conversation.model,
      instanceId: conversation.providerInstanceId,
    })
  }

  async needsCompaction(input: ContextCompactionInput): Promise<boolean> {
    const effective = resolveEffectiveWindow({
      contextWindow: input.conversation.contextWindow,
      workingWindow: input.conversation.workingWindow,
      maxTokens: input.conversation.maxTokens,
    })
    const window = effective.window
    if (!window || window <= 0) return false

    const counter = this.resolveCounter(input.conversation)
    const current = await this.buildContext(
      input,
      input.latestSummary,
      input.messages,
      effective,
      counter,
      input.recalledExcerpts,
    )
    const threshold = window * (this.compactionThreshold(input.conversation) / 100)
    return current.estimate.totalTokens >= threshold
  }

  async compact(
    input: ContextCompactionInput,
    options: ContextCompactionOptions = {},
  ): Promise<ContextCompactionResult> {
    const excerpts = input.recalledExcerpts
    if (!excerpts || excerpts.length === 0) {
      return this.compactCore(input, options, excerpts)
    }
    let remaining = excerpts
    while (true) {
      const result = await this.compactCore(input, options, remaining)
      if (result.ok) {
        return { ...result, recalledExcerpts: remaining }
      }
      if (result.error.code !== "CONTEXT_TOO_LARGE" || remaining.length === 0) {
        return result
      }
      remaining = dropLowestScoredExcerpt(remaining)
    }
  }

  private async compactCore(
    input: ContextCompactionInput,
    options: ContextCompactionOptions,
    recalledExcerpts?: RecalledMessageExcerpt[],
  ): Promise<ContextCompactionResult> {
    const desiredOutput =
      input.conversation.maxTokens ?? DEFAULT_OUTPUT_RESERVE
    const effective = resolveEffectiveWindow({
      contextWindow: input.conversation.contextWindow,
      workingWindow: input.conversation.workingWindow,
      maxTokens: input.conversation.maxTokens,
    })
    const window = effective.window
    const net = effective.net
    const counter = this.resolveCounter(input.conversation)
    if (!window || window <= 0) {
      return this.unchanged(input, desiredOutput)
    }
    if (input.messages.length === 0) {
      const context = await this.buildContext(
        input,
        input.latestSummary,
        [],
        effective,
        counter,
        recalledExcerpts,
      )
      const threshold = window * (this.compactionThreshold(input.conversation) / 100)
      return context.estimate.totalTokens >= threshold
        ? this.tooLarge(input.locale)
        : this.unchanged(input, desiredOutput)
    }

    const plan = resolveContextBudget({
      policy: input.conversation.contextPolicy,
      contextWindow: input.conversation.contextWindow,
      workingWindow: input.conversation.workingWindow,
      maxTokens: input.conversation.maxTokens,
      overrides: {
        memory: input.conversation.memoryOverride,
        summaryOutput: input.conversation.summaryOutputOverride,
        summaryMemory: input.conversation.summaryMemoryOverride,
      },
    })
    const compaction = resolveEffectiveCompaction({
      policy: input.conversation.contextPolicy,
      compactionThreshold: input.conversation.compactionThreshold,
      compactionThresholdExplicit:
        input.conversation.compactionThresholdExplicit,
    })
    const threshold = window * (compaction.threshold / 100)
    const totalBudget = Math.floor(threshold)
    const current = await this.buildContext(
      input,
      input.latestSummary,
      input.messages,
      effective,
      counter,
      recalledExcerpts,
    )
    if (!options.force && current.estimate.totalTokens < threshold) {
      return this.unchanged(input, desiredOutput)
    }

    const targetRatio = compaction.target / 100
    const base = await this.buildContext(
      input,
      undefined,
      [],
      effective,
      counter,
      recalledExcerpts,
    )
    const minimumKept = selectKeptMessages(
      input.messages,
      0,
      undefined,
      counter,
    )
    const minimumKeptTokens = counter
      ? counter.countMessages(minimumKept)
      : estimateMessagesTokens(minimumKept)
    const baseTokens = counter
      ? base.estimate.inputTokens
      : base.estimate.systemTokens
    const fixedTokens = baseTokens + minimumKeptTokens

    let outputTokens = desiredOutput
    let summaryBudget = plan.summaryOutputBudget
    // In net mode the working window already excluded the reply reserve, so
    // it must not be subtracted from the budgets again.
    const outputCost = net ? 0 : outputTokens

    if (fixedTokens + summaryBudget + outputCost > totalBudget) {
      summaryBudget = Math.max(0, totalBudget - fixedTokens - outputCost)
    }
    if (summaryBudget < MIN_SUMMARY_BUDGET && !net) {
      const outputForMinSummary =
        totalBudget - fixedTokens - MIN_SUMMARY_BUDGET
      if (outputForMinSummary >= MIN_OUTPUT_RESERVE) {
        outputTokens = Math.min(desiredOutput, outputForMinSummary)
        summaryBudget = MIN_SUMMARY_BUDGET
      } else {
        outputTokens = Math.min(
          desiredOutput,
          Math.max(MIN_OUTPUT_RESERVE, totalBudget - fixedTokens),
        )
        summaryBudget = 0
      }
    }

    if (fixedTokens + (net ? 0 : outputTokens) > totalBudget) {
      return this.tooLarge(input.locale)
    }

    const outputReduced = net ? false : outputTokens < desiredOutput
    const thresholdBudget = net
      ? totalBudget
      : Math.max(1, totalBudget - outputTokens)
    const targetBudget = net
      ? Math.max(1, Math.floor(window * targetRatio))
      : Math.max(1, Math.floor(window * targetRatio) - outputTokens)
    const keepBudget = Math.max(
      0,
      targetBudget - baseTokens - summaryBudget,
    )
    let kept = selectKeptMessages(
      input.messages,
      keepBudget,
      options.keepRecentMessages,
      counter,
    )
    let prefix = input.messages.slice(0, input.messages.length - kept.length)

    if (
      prefix.length === 0 &&
      options.force &&
      options.keepRecentMessages !== undefined &&
      input.messages.length > options.keepRecentMessages
    ) {
      kept = trimLeadingAssistants(
        input.messages.slice(-options.keepRecentMessages),
      )
      prefix = input.messages.slice(0, input.messages.length - kept.length)
    }

    if (prefix.length === 0) {
      if (options.force) return this.unchanged(input, desiredOutput)
      return this.trimWithoutSummary(
        input,
        effective,
        input.messages,
        thresholdBudget,
        minimumKept.length,
        outputTokens,
        input.latestSummary,
        "NONE",
        outputReduced,
        null,
        counter,
        recalledExcerpts,
      )
    }

    if (summaryBudget < MIN_SUMMARY_BUDGET) {
      return this.trimWithoutSummary(
        input,
        effective,
        kept,
        thresholdBudget,
        minimumKept.length,
        outputTokens,
        input.latestSummary,
        "SUMMARY_FAILED_TRIMMED",
        outputReduced,
        null,
        counter,
        recalledExcerpts,
      )
    }

    const summaryResult = await this.generateSummary.execute(
      input.conversation.id,
      {
        locale: input.locale,
        upToMessageId: prefix[prefix.length - 1].id,
        maxTokens: summaryBudget,
      },
    )

    if (summaryResult.error || !summaryResult.summary) {
      this.logger.warn("Context compaction summary failed; trimming", {
        conversationId: input.conversation.id,
        code: summaryResult.error?.code,
      })
      return this.trimWithoutSummary(
        input,
        effective,
        kept,
        thresholdBudget,
        minimumKept.length,
        outputTokens,
        input.latestSummary,
        "SUMMARY_FAILED_TRIMMED",
        outputReduced,
        null,
        counter,
        recalledExcerpts,
      )
    }

    const summary = toSummaryEntity(summaryResult.summary)
    let finalMessages = kept
    let final = await this.buildContext(
      input,
      summary,
      finalMessages,
      effective,
      counter,
      recalledExcerpts,
    )

    while (
      final.estimate.inputTokens > thresholdBudget &&
      finalMessages.length > minimumKept.length
    ) {
      finalMessages = finalMessages.slice(1)
      final = await this.buildContext(
        input,
        summary,
        finalMessages,
        effective,
        counter,
        recalledExcerpts,
      )
    }

    if (final.estimate.inputTokens > thresholdBudget) {
      this.logger.warn("Compacted summary did not fit; dropping it", {
        conversationId: input.conversation.id,
        summaryTokens: summary.content.length,
      })
      return this.trimWithoutSummary(
        input,
        effective,
        finalMessages,
        thresholdBudget,
        minimumKept.length,
        outputTokens,
        null,
        "SUMMARY_DROPPED",
        outputReduced,
        summaryResult.summary,
        counter,
        recalledExcerpts,
      )
    }

    return {
      ok: true,
      messages: finalMessages,
      summary,
      compacted: true,
      summaryGenerated: summaryResult.summary,
      outputTokens,
      warning: this.pickWarning(input.locale, {
        outputReduced,
        outputTokens,
        trimmed: finalMessages.length < kept.length,
        summaryDropped: false,
      }),
    }
  }

  private async trimWithoutSummary(
    input: ContextCompactionInput,
    effective: EffectiveWindow,
    kept: Message[],
    thresholdBudget: number,
    minimumKeptLength: number,
    outputTokens: number,
    summary: Summary | null,
    warningCode: "SUMMARY_FAILED_TRIMMED" | "SUMMARY_DROPPED" | "NONE",
    outputReduced: boolean,
    summaryGenerated: SummaryDTO | null = null,
    counter?: BoundTokenCounter,
    recalledExcerpts?: RecalledMessageExcerpt[],
  ): Promise<ContextCompactionResult> {
    let messages = kept
    let sourceSummary = summary
    let final = await this.buildContext(
      input,
      sourceSummary,
      messages,
      effective,
      counter,
      recalledExcerpts,
    )

    while (
      final.estimate.inputTokens > thresholdBudget &&
      messages.length > minimumKeptLength
    ) {
      messages = messages.slice(1)
      final = await this.buildContext(
        input,
        sourceSummary,
        messages,
        effective,
        counter,
        recalledExcerpts,
      )
    }

    // The previous summary itself may be the part that does not fit. Dropping
    // it is lossy, but it keeps the conversation usable instead of failing.
    if (final.estimate.inputTokens > thresholdBudget && sourceSummary !== null) {
      sourceSummary = null
      final = await this.buildContext(
        input,
        null,
        messages,
        effective,
        counter,
        recalledExcerpts,
      )
      while (
        final.estimate.inputTokens > thresholdBudget &&
        messages.length > minimumKeptLength
      ) {
        messages = messages.slice(1)
        final = await this.buildContext(
          input,
          null,
          messages,
          effective,
          counter,
          recalledExcerpts,
        )
      }
    }

    if (final.estimate.inputTokens > thresholdBudget) {
      return this.tooLarge(input.locale)
    }

    const summaryDropped = sourceSummary === null && summary !== null
    return {
      ok: true,
      messages,
      summary: sourceSummary,
      compacted: true,
      summaryGenerated,
      outputTokens,
      warning: this.pickWarning(input.locale, {
        outputReduced,
        outputTokens,
        trimmed: messages.length < kept.length,
        summaryDropped: warningCode === "SUMMARY_DROPPED" || summaryDropped,
        summaryFailed:
          !summaryDropped && warningCode === "SUMMARY_FAILED_TRIMMED",
        warningCodeNone: warningCode === "NONE" && !summaryDropped,
      }),
    }
  }

  private pickWarning(
    locale: Locale | undefined,
    options: {
      outputReduced: boolean
      outputTokens: number
      trimmed: boolean
      summaryDropped: boolean
      summaryFailed?: boolean
      warningCodeNone?: boolean
    },
  ): ContextCompactionWarning | null {
    const language = locale ?? "en"
    if (options.summaryDropped) {
      return {
        code: "SUMMARY_DROPPED",
        message: translate(language, "chat.compactionSummaryDropped"),
      }
    }
    if (options.summaryFailed && !options.warningCodeNone) {
      return {
        code: "SUMMARY_FAILED_TRIMMED",
        message: translate(language, "chat.compactionSummaryFailed"),
      }
    }
    if (options.trimmed) {
      return {
        code: "CONTEXT_TRIMMED",
        message: translate(language, "chat.compactionTrimmed"),
      }
    }
    if (options.outputReduced) {
      return {
        code: "OUTPUT_REDUCED",
        message: translate(language, "chat.compactionOutputReduced", {
          count: options.outputTokens,
        }),
      }
    }
    return null
  }

  private unchanged(
    input: ContextCompactionInput,
    outputTokens: number,
  ): ContextCompactionSuccess {
    return {
      ok: true,
      messages: input.messages,
      summary: input.latestSummary,
      compacted: false,
      summaryGenerated: null,
      outputTokens,
      warning: null,
    }
  }

  private tooLarge(locale?: Locale): ContextCompactionFailure {
    return {
      ok: false,
      error: {
        code: "CONTEXT_TOO_LARGE",
        message: translate(locale ?? "en", "errors.CONTEXT_TOO_LARGE"),
      },
    }
  }

  private compactionThreshold(conversation: Conversation): number {
    return resolveEffectiveCompaction({
      policy: conversation.contextPolicy,
      compactionThreshold: conversation.compactionThreshold,
      compactionThresholdExplicit: conversation.compactionThresholdExplicit,
    }).threshold
  }

  private async buildContext(
    input: ContextCompactionInput,
    summary: Summary | null | undefined,
    messages: Message[],
    effective: EffectiveWindow,
    counter?: BoundTokenCounter,
    recalledExcerpts?: RecalledMessageExcerpt[],
  ) {
    const context = await this.promptContextBuilder.build({
      characterVersion: input.characterVersion,
      messages,
      recentMessageCount: messages.length,
      memories: input.memories,
      summary: summary ?? undefined,
      playerCharacter: input.playerCharacter,
      locale: input.locale,
      enableMemoryProposalTool: true,
      filterOocFromHistory: true,
      ...(recalledExcerpts && recalledExcerpts.length > 0
        ? { recalledExcerpts }
        : {}),
    })
    const estimate = counter
      ? estimateContextWithCounter({
          counter,
          systemPrompt: context.systemPrompt,
          messages: context.messages,
          tools: input.tools ?? [buildProposeMemoryChangesTool()],
          outputReserve: effective.outputReserve,
          contextWindow: effective.window,
        })
      : estimateContextTokens({
          systemPrompt: context.systemPrompt,
          messages: context.messages,
          outputReserve: effective.outputReserve,
          contextWindow: effective.window,
        })
    return { context, estimate }
  }
}

/**
 * Selects the newest messages that fit the keep budget. At least the last
 * user turn is kept; the loop starts at the newest message and walks back.
 */
function selectKeptMessages(
  messages: Message[],
  keepBudget: number,
  maxKept?: number,
  counter?: BoundTokenCounter,
): Message[] {
  const kept: Message[] = []
  let used = 0
  let sawUser = false

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const cost = counter
      ? counter.countMessage(message)
      : estimateTextTokens(message.content) + MESSAGE_OVERHEAD_TOKENS
    if (kept.length > 0 && sawUser && used + cost > keepBudget) break
    kept.unshift(message)
    used += cost
    if (message.role === "user") sawUser = true
  }

  let result = trimLeadingAssistants(kept)
  if (maxKept !== undefined && result.length > maxKept) {
    result = trimLeadingAssistants(result.slice(-maxKept))
  }
  return result
}

function dropLowestScoredExcerpt(
  excerpts: RecalledMessageExcerpt[],
): RecalledMessageExcerpt[] {
  let lowestIndex = 0
  for (let index = 1; index < excerpts.length; index += 1) {
    if (excerpts[index]!.score < excerpts[lowestIndex]!.score) {
      lowestIndex = index
    }
  }
  return excerpts.filter((_, index) => index !== lowestIndex)
}

function trimLeadingAssistants(messages: Message[]): Message[] {
  let start = 0
  while (start < messages.length - 1 && messages[start].role === "assistant") {
    start += 1
  }
  return messages.slice(start)
}

function toSummaryEntity(summary: SummaryDTO): Summary {
  return SummaryEntity.reconstruct({
    id: summary.id,
    conversationId: summary.conversationId,
    content: summary.content,
    firstMessageId: summary.firstMessageId,
    lastMessageId: summary.lastMessageId,
    model: summary.model,
    provider: summary.provider,
    createdAt: new Date(summary.createdAt),
    editedAt: summary.editedAt ? new Date(summary.editedAt) : null,
  })
}
