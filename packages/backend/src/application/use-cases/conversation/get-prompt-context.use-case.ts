import type { PromptContextDTO, PromptContextMetadataDTO } from "@workspace/shared/types/context"
import { resolveEffectiveCompaction } from "@workspace/shared/lib/context-policy"
import { resolveEffectiveWindow } from "@workspace/shared/lib/context-window"
import { estimateContextTokens } from "@workspace/shared/lib/token-estimate"
import type { Locale } from "@workspace/shared/i18n"

import { Message } from "../../../domain/entities/message.entity"
import type { TokenCalibrationPort } from "../../../domain/ports/token-calibration.port"
import type { TokenCounterPort } from "../../../domain/ports/token-counter.port"
import { buildProposeMemoryChangesTool } from "../../../lib/propose-memory-changes.tool"
import type { ConversationContextLoader } from "../../services/conversation-context-loader.service"
import type { ContextCompiler } from "../../services/context-compiler.service"
import type { ContextCompactionService } from "../../services/context-compaction.service"
import { estimateContextWithCounter } from "../../services/estimate-context-with-counter"

export class GetPromptContextUseCase {
  constructor(
    private readonly contextLoader: ConversationContextLoader,
    private readonly contextCompiler: ContextCompiler,
    private readonly contextCompaction: ContextCompactionService,
    private readonly tokenCounter?: TokenCounterPort,
    private readonly calibration?: TokenCalibrationPort,
  ) {}

  async execute(
    conversationId: string,
    pendingMessage?: string,
    locale?: Locale,
  ): Promise<PromptContextDTO> {
    const draft = pendingMessage?.trim()
    const pending = draft
      ? Message.create({
          id: `pending-${conversationId}`,
          conversationId,
          role: "user",
          content: draft,
          position: 0,
          alternatives: [],
          alternativesCursor: 0,
          createdAt: new Date(),
          editedAt: null,
        })
      : null

    const loaded = await this.contextLoader.load({
      conversationId,
      ...(pending ? { pendingMessages: [pending] } : {}),
    })
    const { conversation, characterVersion, latestSummary } = loaded

    const messages = loaded.messages
    const pendingCount = pending ? 1 : 0

    const effective = resolveEffectiveWindow({
      contextWindow: conversation.contextWindow,
      workingWindow: conversation.workingWindow,
      maxTokens: conversation.maxTokens,
    })

    const recalledExcerpts = loaded.recalledExcerpts
    const recalledInput =
      recalledExcerpts && recalledExcerpts.length > 0
        ? { recalledExcerpts }
        : {}
    const needsCompaction = await this.contextCompaction.needsCompaction({
      conversation,
      characterVersion,
      messages,
      memories: loaded.promptMemories,
      playerCharacter: loaded.playerCharacter,
      latestSummary,
      locale,
      ...recalledInput,
    })

    const { context, manifest } = await this.contextCompiler.compile({
      conversation,
      characterVersion,
      messages,
      pendingCount,
      excludedCount: loaded.excludedMessageId ? 1 : 0,
      memories: loaded.memories,
      promptMemories: loaded.promptMemories,
      memorySelection: loaded.memorySelection,
      ...(loaded.embedding ? { embedding: loaded.embedding } : {}),
      summary: latestSummary,
      playerCharacter: loaded.playerCharacter,
      lorebook: loaded.lorebook,
      locale,
      outputReserve: effective.outputReserve,
      tools: [buildProposeMemoryChangesTool()],
      ...recalledInput,
      ...(loaded.messageRag ? { messageRag: loaded.messageRag } : {}),
      compaction: { needed: needsCompaction, applied: false },
    })

    const totalCharacters =
      context.systemPrompt.length +
      context.messages.reduce((acc, message) => acc + message.content.length, 0)
    const counter = this.tokenCounter?.resolve({
      conversationId: conversation.id,
      provider: conversation.provider ?? "",
      model: conversation.model,
      instanceId: conversation.providerInstanceId,
    })
    const tokenEstimate = counter
      ? estimateContextWithCounter({
          counter,
          systemPrompt: context.systemPrompt,
          messages: context.messages,
          tools: [buildProposeMemoryChangesTool()],
          outputReserve: effective.outputReserve,
          contextWindow: effective.window,
        })
      : estimateContextTokens({
          systemPrompt: context.systemPrompt,
          messages: context.messages,
          outputReserve: effective.outputReserve,
          contextWindow: effective.window,
        })
    const tokenizer = counter?.info ?? manifest?.tokenizer
    const toolTokens = counter ? tokenEstimate.toolTokens : manifest?.toolTokens
    const lastUsage =
      this.calibration?.getLastUsage(conversation.id) ??
      manifest?.lastUsage ??
      null

    const metadata: PromptContextMetadataDTO = {
      characterName: characterVersion.name,
      characterVersion: characterVersion.versionNumber,
      summaryId: latestSummary?.id ?? null,
      memoryCount: loaded.promptMemories.length,
      recentMessageCount: context.messages.length,
      totalContextMessages: context.messages.length,
      totalCharacters,
      systemTokens: tokenEstimate.systemTokens,
      messageTokens: tokenEstimate.messageTokens,
      inputTokens: tokenEstimate.inputTokens,
      outputReserve: tokenEstimate.outputReserve,
      totalTokens: tokenEstimate.totalTokens,
      contextWindow: tokenEstimate.contextWindow,
      contextPercent: tokenEstimate.contextPercent,
      compactionThreshold: resolveEffectiveCompaction({
        policy: conversation.contextPolicy,
        compactionThreshold: conversation.compactionThreshold,
        compactionThresholdExplicit: conversation.compactionThresholdExplicit,
      }).threshold,
      ...(tokenizer ? { tokenizer } : {}),
      ...(toolTokens !== undefined ? { toolTokens } : {}),
      ...(lastUsage ? { lastUsage } : {}),
    }

    return {
      systemPrompt: context.systemPrompt,
      messages: context.messages,
      metadata,
      manifest,
    }
  }
}
