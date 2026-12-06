/**
 * Conservative token estimation for prompts. It is deliberately dependency
 * free: local models use different tokenizers, so an exact count is not
 * portable. `chars / 3` over-estimates Spanish and English prose, and the
 * safety margin leaves room for formatting overhead.
 */
const MESSAGE_OVERHEAD_TOKENS = 4
// `chars / 3` with a 10% safety margin, expressed as integer math so the
// ceiling does not drift (30 chars must be 11 tokens, not 12).
const TOKENS_PER_CHAR_NUMERATOR = 11
const TOKENS_PER_CHAR_DENOMINATOR = 30

const estimateTextTokensByLength = (length: number): number =>
  Math.ceil((length * TOKENS_PER_CHAR_NUMERATOR) / TOKENS_PER_CHAR_DENOMINATOR)

export const estimateTextTokens = (text: string): number =>
  estimateTextTokensByLength(text.length)

export const estimateMessagesTokens = (
  messages: readonly { content: string }[],
): number =>
  messages.reduce(
    (total, message) =>
      total + estimateTextTokens(message.content) + MESSAGE_OVERHEAD_TOKENS,
    0,
  )

/**
 * Conservative fallback for models without a known tokenizer. Latin, common
 * punctuation and inherited marks keep the S121 baseline; emoji and complex
 * scripts are counted per code point so CJK or Arabic text is never
 * underestimated the way `chars / 3` does.
 */
const SIMPLE_SCRIPT_PATTERN =
  /[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u
// Emoji are `Script=Common` in Unicode, so they must be detected first.
const PICTOGRAPH_PATTERN =
  /[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u
const CJK_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const EMOJI_TOKENS = 3
// The approved starting weight was 1 (upgradeable to 1.5/2); cl100k counts the
// CJK sample as 14 tokens, so 1.5 per character still undershoots.
const CJK_TOKENS = 2
const COMPLEX_SCRIPT_TOKENS = 1

export const estimateScriptAwareTokens = (text: string): number => {
  let simple = 0
  let complex = 0

  for (const character of text) {
    if (PICTOGRAPH_PATTERN.test(character)) {
      complex += EMOJI_TOKENS
      continue
    }
    if (SIMPLE_SCRIPT_PATTERN.test(character)) {
      simple += 1
      continue
    }
    complex += CJK_PATTERN.test(character)
      ? CJK_TOKENS
      : COMPLEX_SCRIPT_TOKENS
  }

  return Math.ceil(
    (simple * TOKENS_PER_CHAR_NUMERATOR) / TOKENS_PER_CHAR_DENOMINATOR +
      complex,
  )
}

export interface ContextTokenEstimate {
  systemTokens: number
  messageTokens: number
  inputTokens: number
  outputReserve: number
  totalTokens: number
  contextWindow: number | null
  contextPercent: number | null
  /** Tools plus chat template overhead; only a bound token counter can measure it. */
  toolTokens: number
}

export const estimateContextTokens = (params: {
  systemPrompt: string
  messages: readonly { content: string }[]
  outputReserve: number
  contextWindow: number | null | undefined
}): ContextTokenEstimate => {
  const systemTokens = estimateTextTokens(params.systemPrompt)
  const messageTokens = estimateMessagesTokens(params.messages)
  const inputTokens = systemTokens + messageTokens
  const outputReserve = Math.max(0, params.outputReserve)
  const totalTokens = inputTokens + outputReserve
  const contextWindow =
    params.contextWindow && params.contextWindow > 0
      ? params.contextWindow
      : null
  return {
    systemTokens,
    messageTokens,
    inputTokens,
    outputReserve,
    totalTokens,
    contextWindow,
    contextPercent: contextWindow
      ? Math.round((totalTokens / contextWindow) * 100)
      : null,
    // The legacy estimator does not count tools; keep the field explicit so
    // consumers stop relying on its absence.
    toolTokens: 0,
  }
}
