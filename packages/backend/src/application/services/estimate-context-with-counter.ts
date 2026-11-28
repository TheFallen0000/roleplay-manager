import type { ContextTokenEstimate } from "@workspace/shared/lib/token-estimate"

import type {
  BoundTokenCounter,
  TokenCountableMessage,
} from "../../domain/ports/token-counter.port"
import type { ToolDefinition } from "../../domain/value-objects/prompt-context"

export interface EstimateContextWithCounterInput {
  counter: BoundTokenCounter
  systemPrompt: string
  messages: readonly TokenCountableMessage[]
  tools?: readonly ToolDefinition[]
  outputReserve: number
  contextWindow: number | null | undefined
}

/**
 * Replaces the heuristic `estimateContextTokens` in production. It keeps the
 * reserve/percentage arithmetic and derives the tool row from the difference
 * between the full prompt count and the system/messages counts.
 */
export const estimateContextWithCounter = (
  params: EstimateContextWithCounterInput,
): ContextTokenEstimate => {
  const { counter } = params
  const inputTokens = counter.countPrompt(
    params.systemPrompt,
    params.messages,
    params.tools,
  )
  const systemTokens = counter.countText(params.systemPrompt)
  const messageTokens = counter.countMessages(params.messages)
  const toolTokens = Math.max(0, inputTokens - systemTokens - messageTokens)
  const outputReserve = Math.max(0, params.outputReserve)
  const totalTokens = inputTokens + outputReserve
  const contextWindow =
    params.contextWindow && params.contextWindow > 0
      ? params.contextWindow
      : null

  return {
    systemTokens,
    messageTokens,
    toolTokens,
    inputTokens,
    outputReserve,
    totalTokens,
    contextWindow,
    contextPercent: contextWindow
      ? Math.round((totalTokens / contextWindow) * 100)
      : null,
  }
}
