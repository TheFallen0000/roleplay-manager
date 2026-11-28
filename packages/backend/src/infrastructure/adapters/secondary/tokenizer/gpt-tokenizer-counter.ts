import { estimateScriptAwareTokens } from "@workspace/shared/lib/token-estimate"
import type {
  TokenizerFamily,
  TokenizerInfo,
} from "@workspace/shared/types/tokenizer"
import * as cl100kBase from "gpt-tokenizer/model/gpt-3.5-turbo"
import * as o200kBase from "gpt-tokenizer/model/gpt-4o"
import * as harmonyBase from "gpt-tokenizer/model/gpt-oss-20b"
import * as r50kBase from "gpt-tokenizer/model/text-ada-001"
import * as p50kBase from "gpt-tokenizer/model/text-davinci-003"

import type {
  BoundTokenCounter,
  TokenCountableMessage,
  TokenCounterContext,
  TokenCounterPort,
} from "../../../../domain/ports/token-counter.port"
import type { TokenCalibrationPort } from "../../../../domain/ports/token-calibration.port"
import type { ToolDefinition } from "../../../../domain/value-objects/prompt-context"
import { TokenCountCache } from "./count-cache"
import { resolveFamily } from "./model-encoding"
import { buildTokenCalibrationKey } from "./token-usage-calibration-cache"

const MESSAGE_OVERHEAD_TOKENS = 4
const TOOL_SCHEMA_OVERHEAD_TOKENS = 9

interface FunctionDefinitionLike {
  name: string
  description?: string
  parameters?: {
    type: "object"
    properties: Record<string, unknown>
    required?: string[]
  }
}

interface ChatCompletionRequestLike {
  messages: readonly TokenCountableMessage[]
  functions?: readonly FunctionDefinitionLike[]
}

interface EncodingApi {
  countTokens(text: string): number
  encodeChat?(messages: readonly TokenCountableMessage[]): readonly number[]
  countChatCompletionTokens?(request: ChatCompletionRequestLike): number
}

const ENCODINGS: Record<TokenizerFamily, EncodingApi> = {
  o200k_base: o200kBase as unknown as EncodingApi,
  o200k_harmony: harmonyBase as unknown as EncodingApi,
  cl100k_base: cl100kBase as unknown as EncodingApi,
  p50k_base: p50kBase as unknown as EncodingApi,
  r50k_base: r50kBase as unknown as EncodingApi,
}

/**
 * Exact local counts for OpenAI families; calibrated or script-aware fallback
 * for everything else. The port stays synchronous so pure selectors can use it.
 */
export class GptTokenizerCounter implements TokenCounterPort {
  private readonly countCache: TokenCountCache

  constructor(
    private readonly calibration: TokenCalibrationPort,
    countCache?: TokenCountCache,
  ) {
    this.countCache = countCache ?? new TokenCountCache()
  }

  resolve(ctx: TokenCounterContext): BoundTokenCounter {
    const family = resolveFamily(ctx.provider, ctx.model)
    const key = buildTokenCalibrationKey(
      ctx.conversationId,
      ctx.provider,
      ctx.instanceId,
      ctx.model,
    )
    const ratio = family ? null : this.calibration.getRatio(key)
    const info: TokenizerInfo = {
      family,
      source: family ? "exact" : ratio !== null ? "calibrated" : "heuristic",
      model: ctx.model ?? null,
      calibrationFactor: family ? null : ratio,
    }

    const encoding = family ? ENCODINGS[family] : null
    const applyCalibration = (tokens: number): number =>
      ratio === null ? tokens : Math.ceil(tokens * ratio)

    const countText = (text: string): number => {
      if (!family || !encoding) {
        return applyCalibration(estimateScriptAwareTokens(text))
      }

      const cached = this.countCache.get(family, text)
      if (cached !== null) return cached

      const tokens = encoding.countTokens(text)
      this.countCache.set(family, text, tokens)
      return tokens
    }

    const countMessage = (message: TokenCountableMessage): number =>
      countText(message.content) + MESSAGE_OVERHEAD_TOKENS

    const countMessages = (
      messages: readonly TokenCountableMessage[],
    ): number => {
      if (encoding?.encodeChat) {
        return encoding.encodeChat(messages).length
      }
      return messages.reduce(
        (total, message) => total + countMessage(message),
        0,
      )
    }

    const countPrompt = (
      systemPrompt: string,
      messages: readonly TokenCountableMessage[],
      tools?: readonly ToolDefinition[],
    ): number => {
      const functions = tools?.map((tool) => tool.function) ?? []
      const chat = [
        { role: "system", content: systemPrompt },
        ...messages,
      ]

      if (encoding) {
        if (encoding.countChatCompletionTokens) {
          return encoding.countChatCompletionTokens({
            messages: chat,
            ...(functions.length > 0 ? { functions } : {}),
          })
        }

        const base = encoding.encodeChat
          ? encoding.encodeChat(chat).length
          : chat.reduce(
              (total, message) => total + countMessage(message),
              0,
            )

        if (functions.length === 0) return base

        return (
          base +
          encoding.countTokens(JSON.stringify(functions)) +
          TOOL_SCHEMA_OVERHEAD_TOKENS * functions.length
        )
      }

      const toolsTokens =
        functions.length > 0
          ? applyCalibration(
              estimateScriptAwareTokens(JSON.stringify(functions)),
            ) +
            TOOL_SCHEMA_OVERHEAD_TOKENS * functions.length
          : 0

      return countText(systemPrompt) + countMessages(messages) + toolsTokens
    }

    return { info, countText, countMessage, countMessages, countPrompt }
  }
}

// Re-exported here so consumers only need the counter module.
export { TokenCountCache } from "./count-cache"
