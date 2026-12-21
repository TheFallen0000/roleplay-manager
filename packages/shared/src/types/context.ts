import type { ContextPolicyId } from "../lib/context-policy"
import type { ObservedUsage, TokenizerInfo } from "./tokenizer"

export interface PromptContextMessageDTO {
  role: "system" | "user" | "assistant"
  content: string
}

export interface PromptContextMetadataDTO {
  characterName: string
  characterVersion: number
  summaryId: string | null
  memoryCount: number
  recentMessageCount: number
  totalContextMessages: number
  totalCharacters: number
  /** Estimated tokens of the system prompt. */
  systemTokens: number
  /** Estimated tokens of the message window (including the pending message). */
  messageTokens: number
  /** systemTokens + messageTokens. */
  inputTokens: number
  /** Tokens reserved for the reply. */
  outputReserve: number
  /** inputTokens + outputReserve. */
  totalTokens: number
  contextWindow: number | null
  contextPercent: number | null
  /** Percentage that triggers automatic compaction on send. */
  compactionThreshold: number
  /** Tokenizer provenance for the estimates above. */
  tokenizer?: TokenizerInfo
  /** Tools plus chat template overhead included in `inputTokens`. */
  toolTokens?: number
  /** Latest provider-reported usage for the conversation, when known. */
  lastUsage?: ObservedUsage
}

export interface ContextManifestSectionDTO {
  id: string
  source: "system" | "history" | "pending"
  tokens: number
  characters: number
  included: boolean
  reason: string
  itemCount?: number
}

export type MemorySelectionReason =
  | "actor"
  | "keyword"
  | "priority"
  | "thread"
  | "budget"
  | "decay"
  | "semantic"
  | "hybrid"
  | "not-relevant"

export interface ContextManifestMemorySelectionDTO {
  id: string
  included: boolean
  score: number
  reason: MemorySelectionReason
}

export type MessageRagSelectionReason =
  | "semantic"
  | "budget"
  | "duplicate"
  | "below-threshold"
  | "stale"

export interface MessageRagSelectionDTO {
  messageId: string
  position: number
  chunkIndex: number
  included: boolean
  score: number
  reason: MessageRagSelectionReason
}

export interface ContextBudgetOverrideResolutionDTO {
  requested: number
  applied: number
  clipped: boolean
}

export interface ContextBudgetDTO {
  window: number | null
  outputReserve: number
  memory: number
  summaryOutput: number
  summaryMemory: number
  compactionThreshold: number
  compactionTarget: number
  overrides?: {
    memory?: ContextBudgetOverrideResolutionDTO
    summaryOutput?: ContextBudgetOverrideResolutionDTO
    summaryMemory?: ContextBudgetOverrideResolutionDTO
  }
}

export interface ContextManifestDTO {
  version: 1
  model: string | null
  contextWindow: number | null
  outputReserve: number
  estimatedInputTokens: number
  estimatedTotalTokens: number
  /** Tokenizer provenance for the estimates in this manifest. */
  tokenizer?: TokenizerInfo
  /** Tools plus chat template overhead included in `estimatedInputTokens`. */
  toolTokens?: number
  /** Latest provider-reported usage; absent from the pre-send preview. */
  lastUsage?: ObservedUsage
  contextPolicy: ContextPolicyId
  budget: ContextBudgetDTO
  compaction: {
    needed: boolean
    applied: boolean
    threshold: number
    explicit: boolean
  }
  summary: {
    id: string | null
    firstMessageId: string | null
    lastMessageId: string | null
    messagesAfter: number
  }
  memories: {
    total: number
    included: number
    excluded: number
    selection: ContextManifestMemorySelectionDTO[]
    /** Vector index status for the conversation; only present with config. */
    embedding?: {
      enabled: boolean
      provider?: string
      model?: string
      indexed: number
      missing: number
    }
  }
  lorebook?: {
    /** Activated entries dropped because the token budget was exceeded. */
    overBudget: number
    /** Linked lorebook version that fed the prompt (S133). */
    versionNumber?: number
    sourceKey?: string
  }
  messageRag?: {
    enabled: boolean
    recalled: number
    tokens: number
    budget: number
    selection: MessageRagSelectionDTO[]
  }
  messages: {
    afterSummary: number
    pending: number
    excluded: number
    total: number
  }
  sections: ContextManifestSectionDTO[]
}

export interface PromptContextDTO {
  systemPrompt: string
  messages: PromptContextMessageDTO[]
  metadata: PromptContextMetadataDTO
  manifest?: ContextManifestDTO
}
