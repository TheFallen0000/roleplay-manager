import {
  estimateMessagesTokens,
  estimateTextTokens,
} from "@workspace/shared/lib/token-estimate"

/**
 * Structural fakes for the S139 tokenizer contract. They intentionally avoid
 * importing the not-yet-existing port modules so the rest of an existing test
 * file keeps running while the new assertions fail.
 */
export interface FakeTokenizerInfo {
  family:
    | "o200k_base"
    | "o200k_harmony"
    | "cl100k_base"
    | "p50k_base"
    | "r50k_base"
    | null
  source: "exact" | "calibrated" | "heuristic"
  model: string | null
  calibrationFactor: number | null
}

export interface FakeBoundTokenCounter {
  info: FakeTokenizerInfo
  countText(text: string): number
  countMessage(message: { role: string; content: string }): number
  countMessages(
    messages: readonly { role: string; content: string }[],
  ): number
  countPrompt(
    systemPrompt: string,
    messages: readonly { role: string; content: string }[],
    tools?: readonly unknown[],
  ): number
}

export interface FakeObservedUsage {
  promptTokens: number
  completionTokens: number
  source: "ollama" | "openai-compatible"
  at: string
}

export interface FakeBoundOptions {
  info?: Partial<FakeTokenizerInfo>
  countText?: (text: string) => number
  countMessages?: (messages: readonly { role: string; content: string }[]) => number
  countPrompt?: (
    systemPrompt: string,
    messages: readonly { role: string; content: string }[],
    tools?: readonly unknown[],
  ) => number
  messageOverhead?: number
  toolOverhead?: number
}

export const createFakeBoundTokenCounter = (
  options: FakeBoundOptions = {},
): FakeBoundTokenCounter => {
  const countText = options.countText ?? ((text: string) => text.length)
  const messageOverhead = options.messageOverhead ?? 4
  const toolOverhead = options.toolOverhead ?? 250
  const countMessage = (message: { role: string; content: string }) =>
    countText(message.content) + messageOverhead
  const countMessages = (
    messages: readonly { role: string; content: string }[],
  ) => messages.reduce((total, message) => total + countMessage(message), 0)
  const countPrompt = (
    systemPrompt: string,
    messages: readonly { role: string; content: string }[],
    tools?: readonly unknown[],
  ) =>
    countText(systemPrompt) +
    countMessages(messages) +
    (tools && tools.length > 0 ? toolOverhead : 0)

  return {
    info: {
      family: null,
      source: "heuristic",
      model: "fake-model",
      calibrationFactor: null,
      ...options.info,
    },
    countText,
    countMessage,
    countMessages,
    countPrompt: options.countPrompt ?? countPrompt,
  }
}

export const createFakeTokenCounter = (bound: FakeBoundTokenCounter) => ({
  resolve: (_ctx: {
    conversationId: string
    provider: string
    model: string | null
    instanceId?: string | null
  }) => bound,
})

/**
 * A counter whose counts are exactly the S121 heuristic. It reproduces the
 * legacy behaviour when injected, which is what S139-COMP-2 and the eval parity
 * scenario assert.
 */
export const createLegacyBoundTokenCounter = (): FakeBoundTokenCounter => ({
  info: {
    family: null,
    source: "heuristic",
    model: "legacy",
    calibrationFactor: null,
  },
  countText: (text) => estimateTextTokens(text),
  countMessage: (message) => estimateTextTokens(message.content) + 4,
  countMessages: (messages) => estimateMessagesTokens(messages),
  countPrompt: (systemPrompt, messages) =>
    estimateTextTokens(systemPrompt) + estimateMessagesTokens(messages),
})

export class FakeTokenCalibrationPort {
  readonly records: Array<{
    key: string
    observedPromptTokens: number
    estimatedPromptTokens: number
  }> = []

  private readonly ratios = new Map<string, number>()
  private readonly lastUsages = new Map<string, FakeObservedUsage>()

  getRatio(key: string): number | null {
    return this.ratios.get(key) ?? null
  }

  record(
    key: string,
    observedPromptTokens: number,
    estimatedPromptTokens: number,
  ): void {
    this.records.push({ key, observedPromptTokens, estimatedPromptTokens })
    if (estimatedPromptTokens <= 0) return
    const next = Math.min(
      2,
      Math.max(0.5, observedPromptTokens / estimatedPromptTokens),
    )
    this.ratios.set(key, next)
  }

  setRatio(key: string, ratio: number): void {
    this.ratios.set(key, ratio)
  }

  setLastUsage(conversationId: string, usage: FakeObservedUsage): void {
    this.lastUsages.set(conversationId, usage)
  }

  getLastUsage(conversationId: string): FakeObservedUsage | null {
    return this.lastUsages.get(conversationId) ?? null
  }

  recordUsage(conversationId: string, usage: FakeObservedUsage): void {
    this.lastUsages.set(conversationId, usage)
  }
}
