import {
  hasExplicitCompactionThreshold,
  resolveContextBudget,
  resolveEffectiveCompaction,
} from "@workspace/shared/lib/context-policy"
import { resolveEffectiveWindow } from "@workspace/shared/lib/context-window"
import {
  estimateMessagesTokens,
  estimateTextTokens,
} from "@workspace/shared/lib/token-estimate"
import type {
  ContextManifestDTO,
  ContextManifestMemorySelectionDTO,
  ContextManifestSectionDTO,
} from "@workspace/shared/types/context"
import type { Locale } from "@workspace/shared/i18n"

import type { CharacterVersion } from "../../domain/entities/character-version.entity"
import type { Conversation } from "../../domain/entities/conversation.entity"
import type { Memory } from "../../domain/entities/memory.entity"
import type { Message } from "../../domain/entities/message.entity"
import type { Summary } from "../../domain/entities/summary.entity"
import type {
  PromptContextBuilder,
  PromptContextLorebook,
} from "../../domain/ports/prompt-context-builder"
import type { TokenCalibrationPort } from "../../domain/ports/token-calibration.port"
import type { TokenCounterPort } from "../../domain/ports/token-counter.port"
import type {
  PromptContext,
  RecalledMessageExcerpt,
  ToolDefinition,
} from "../../domain/value-objects/prompt-context"
import { estimateContextWithCounter } from "./estimate-context-with-counter"

export interface ContextCompileInput {
  conversation: Conversation
  characterVersion: CharacterVersion
  /** Messages after the summary boundary, including pending ones. */
  messages: Message[]
  /** How many of the last messages are pending (not persisted yet). */
  pendingCount: number
  /** Messages removed from the window (for example, being regenerated). */
  excludedCount: number
  /** Unfiltered memories, to report how many were excluded. */
  memories: Memory[]
  /** Memories actually sent in the system prompt. */
  promptMemories: Memory[]
  /** Per-memory selection detail exposed in the manifest. */
  memorySelection?: ContextManifestMemorySelectionDTO[]
  summary: Summary | null
  playerCharacter?: { name: string; description: string }
  lorebook?: PromptContextLorebook
  /** Derived vector index status; copied into the manifest when present. */
  embedding?: {
    enabled: boolean
    provider?: string
    model?: string
    indexed: number
    missing: number
  }
  locale?: Locale
  outputReserve: number
  compaction: { needed: boolean; applied: boolean }
  /** Tools sent with the chat prompt; counted by the tokenizer when present. */
  tools?: ToolDefinition[]
  /** Recalled message fragments for the `recalled` section (S148). */
  recalledExcerpts?: RecalledMessageExcerpt[]
  /** Message RAG selection metadata copied into the manifest when present. */
  messageRag?: NonNullable<ContextManifestDTO["messageRag"]>
}

export interface CompiledContext {
  context: PromptContext
  manifest: ContextManifestDTO
  /** Internal calibration denominator: the prompt count before calibration. */
  rawEstimatedInputTokens?: number
}

const PENDING_REASON = "Pending messages not yet persisted"
const HISTORY_REASON = "Conversation history after the summary"

/**
 * Turns the selected sources into the final prompt plus a manifest that explains
 * it. Read-only: it does not persist, compact or call providers.
 */
export class ContextCompiler {
  constructor(
    private readonly promptContextBuilder: PromptContextBuilder,
    private readonly tokenCounter?: TokenCounterPort,
    private readonly calibration?: TokenCalibrationPort,
  ) {}

  async compile(input: ContextCompileInput): Promise<CompiledContext> {
    const recalledExcerpts =
      input.recalledExcerpts && input.recalledExcerpts.length > 0
        ? input.recalledExcerpts
        : undefined
    const { context, sections } = await this.promptContextBuilder.buildWithSections(
      {
        characterVersion: input.characterVersion,
        messages: input.messages,
        recentMessageCount: input.messages.length,
        memories: input.promptMemories,
        summary: input.summary ?? undefined,
        playerCharacter: input.playerCharacter,
        lorebook: input.lorebook,
        locale: input.locale,
        enableMemoryProposalTool: true,
        filterOocFromHistory: true,
        ...(recalledExcerpts ? { recalledExcerpts } : {}),
      },
    )

    const pendingCount = Math.min(
      Math.max(0, input.pendingCount),
      context.messages.length,
    )
    const historyMessages = context.messages.slice(
      0,
      context.messages.length - pendingCount,
    )
    const pendingMessages =
      pendingCount > 0 ? context.messages.slice(-pendingCount) : []

    const counter = this.tokenCounter?.resolve({
      conversationId: input.conversation.id,
      provider: input.conversation.provider ?? "",
      model: input.conversation.model,
      instanceId: input.conversation.providerInstanceId,
    })

    const manifestSections: ContextManifestSectionDTO[] = sections.map(
      (section) => ({
        id: section.id,
        source: section.source,
        tokens: counter
          ? counter.countText(section.content)
          : estimateTextTokens(section.content),
        characters: section.content.length,
        included: true,
        reason: section.reason,
        ...(section.itemCount !== undefined
          ? { itemCount: section.itemCount }
          : {}),
      }),
    )

    manifestSections.push({
      id: "history",
      source: "history",
      tokens: counter
        ? counter.countMessages(historyMessages)
        : estimateMessagesTokens(historyMessages),
      characters: sumCharacters(historyMessages),
      included: historyMessages.length > 0,
      reason: HISTORY_REASON,
      itemCount: historyMessages.length,
    })

    if (pendingMessages.length > 0) {
      manifestSections.push({
        id: "pending",
        source: "pending",
        tokens: counter
          ? counter.countMessages(pendingMessages)
          : estimateMessagesTokens(pendingMessages),
        characters: sumCharacters(pendingMessages),
        included: true,
        reason: PENDING_REASON,
        itemCount: pendingMessages.length,
      })
    }

    const effective = resolveEffectiveWindow({
      contextWindow: input.conversation.contextWindow,
      workingWindow: input.conversation.workingWindow,
      maxTokens: input.conversation.maxTokens,
    })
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
    // The plan owns the reply reserve: a caller fallback must not inflate the
    // manifest beyond the conversation's own maximum, but a smaller caller
    // reserve (for example after compaction) still wins.
    const outputReserve = effective.net
      ? 0
      : Math.min(input.outputReserve, plan.outputReserve)
    const compaction = resolveEffectiveCompaction({
      policy: input.conversation.contextPolicy,
      compactionThreshold: input.conversation.compactionThreshold,
      compactionThresholdExplicit:
        input.conversation.compactionThresholdExplicit,
    })
    const compactionExplicit = hasExplicitCompactionThreshold(
      input.conversation.compactionThreshold,
      input.conversation.compactionThresholdExplicit,
    )

    const tokenEstimate = counter
      ? estimateContextWithCounter({
          counter,
          systemPrompt: context.systemPrompt,
          messages: context.messages,
          tools: input.tools,
          outputReserve,
          contextWindow: effective.window,
        })
      : null
    const estimatedInputTokens =
      tokenEstimate?.inputTokens ??
      estimateTextTokens(context.systemPrompt) +
        estimateMessagesTokens(context.messages)
    const calibrationFactor = counter?.info.calibrationFactor
    const rawEstimatedInputTokens = counter
      ? (counter.countPromptRaw?.(
          context.systemPrompt,
          context.messages,
          input.tools,
        ) ??
        Math.round(
          estimatedInputTokens /
            (calibrationFactor !== null &&
            calibrationFactor !== undefined &&
            calibrationFactor > 0
              ? calibrationFactor
              : 1),
        ))
      : null
    const lastUsage =
      counter && this.calibration
        ? (this.calibration.getLastUsage(input.conversation.id) ?? null)
        : null

    const manifest: ContextManifestDTO = {
      version: 1,
      model: input.conversation.model ?? null,
      contextWindow: effective.window,
      outputReserve,
      estimatedInputTokens,
      estimatedTotalTokens: estimatedInputTokens + outputReserve,
      ...(counter
        ? {
            tokenizer: counter.info,
            toolTokens: tokenEstimate?.toolTokens ?? 0,
          }
        : {}),
      ...(lastUsage ? { lastUsage } : {}),
      contextPolicy: input.conversation.contextPolicy,
      budget: {
        window: plan.window,
        outputReserve: plan.outputReserve,
        memory: plan.memoryBudget,
        summaryOutput: plan.summaryOutputBudget,
        summaryMemory: plan.summaryMemoryBudget,
        compactionThreshold: compaction.threshold,
        compactionTarget: compaction.target,
        ...(plan.overrides ? { overrides: plan.overrides } : {}),
      },
      compaction: {
        needed: input.compaction.needed,
        applied: input.compaction.applied,
        threshold: compaction.threshold,
        explicit: compactionExplicit,
      },
      summary: {
        id: input.summary?.id ?? null,
        firstMessageId: input.summary?.firstMessageId ?? null,
        lastMessageId: input.summary?.lastMessageId ?? null,
        messagesAfter: Math.max(
          0,
          input.messages.length - pendingCount + input.excludedCount,
        ),
      },
      memories: {
        total: input.memories.length,
        included: input.promptMemories.length,
        excluded: Math.max(
          0,
          input.memories.length - input.promptMemories.length,
        ),
        selection: input.memorySelection ?? [],
        ...(input.embedding ? { embedding: input.embedding } : {}),
      },
      ...(input.lorebook
        ? {
            lorebook: {
              overBudget: input.lorebook.overBudgetCount ?? 0,
              ...(input.lorebook.versionNumber !== undefined
                ? { versionNumber: input.lorebook.versionNumber }
                : {}),
              ...(input.lorebook.sourceKey !== undefined
                ? { sourceKey: input.lorebook.sourceKey }
                : {}),
            },
          }
        : {}),
      ...(input.messageRag && recalledExcerpts
        ? { messageRag: input.messageRag }
        : {}),
      messages: {
        afterSummary: Math.max(
          0,
          input.messages.length - pendingCount + input.excludedCount,
        ),
        pending: pendingCount,
        excluded: input.excludedCount,
        total: input.messages.length + input.excludedCount,
      },
      sections: manifestSections,
    }

    return {
      context,
      manifest,
      ...(rawEstimatedInputTokens !== null ? { rawEstimatedInputTokens } : {}),
    }
  }
}

const sumCharacters = (messages: readonly { content: string }[]): number =>
  messages.reduce((total, message) => total + message.content.length, 0)
