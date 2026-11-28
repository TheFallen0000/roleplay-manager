import type { TokenizerInfo } from "@workspace/shared/types/tokenizer"

import type { ToolDefinition } from "../value-objects/prompt-context"

export interface TokenCounterContext {
  conversationId: string
  provider: string
  model: string | null
  instanceId?: string | null
}

export interface TokenCountableMessage {
  role: string
  content: string
}

export interface BoundTokenCounter {
  info: TokenizerInfo
  countText(text: string): number
  /** Text plus a fixed per-message chat overhead. */
  countMessage(message: TokenCountableMessage): number
  countMessages(messages: readonly TokenCountableMessage[]): number
  /** System prompt plus messages and tools, including chat template overhead. */
  countPrompt(
    systemPrompt: string,
    messages: readonly TokenCountableMessage[],
    tools?: readonly ToolDefinition[],
  ): number
}

export interface TokenCounterPort {
  /** Resolves the family and calibration for one conversation and binds a counter. */
  resolve(ctx: TokenCounterContext): BoundTokenCounter
}
