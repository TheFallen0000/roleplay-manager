import { parseOoc } from "./ooc-parser"
import { estimateTextTokens } from "./token-estimate"

export const MESSAGE_RAG_BUDGET = {
  ratio: 0.1,
  min: 256,
  max: 2048,
  fallback: 512,
} as const

export const MESSAGE_RAG_THRESHOLD = 0.55

export const MESSAGE_RAG_REMOTE_LIMIT = {
  min: 1,
  max: 10000,
  default: 200,
} as const

export const MESSAGE_RAG_VERSION = 1

export const MESSAGE_RAG_CANDIDATE_CAP = 500

export interface MessageRagChunk {
  start: number
  end: number
  text: string
}

const CHUNK_TARGET_TOKENS = 256
const CHUNK_MIN_TOKENS = 16
const CHUNK_MAX_COUNT = 8
const MIN_CLEAN_CHARS = 32

export const clampMessageRagRemoteLimit = (value: number): number => {
  if (!Number.isFinite(value)) return MESSAGE_RAG_REMOTE_LIMIT.default
  return Math.min(
    MESSAGE_RAG_REMOTE_LIMIT.max,
    Math.max(MESSAGE_RAG_REMOTE_LIMIT.min, Math.trunc(value)),
  )
}

const fitsChunk = (text: string): boolean =>
  estimateTextTokens(text) <= CHUNK_TARGET_TOKENS

const splitOversizedSegment = (segment: string): string[] => {
  if (fitsChunk(segment)) return [segment]

  const pieces: string[] = []
  let offset = 0
  while (offset < segment.length) {
    const remaining = segment.length - offset
    let low = 1
    let high = remaining
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (fitsChunk(segment.slice(offset, offset + mid))) low = mid
      else high = mid - 1
    }
    pieces.push(segment.slice(offset, offset + low))
    offset += low
  }
  return pieces
}

const splitOnLineBoundaries = (text: string): string[] => {
  const segments: string[] = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") {
      segments.push(text.slice(start, index + 1))
      start = index + 1
    }
  }
  if (start < text.length) segments.push(text.slice(start))
  return segments
}

/**
 * Deterministic, overlap-free chunks over the OOC-cleaned message text. Offsets
 * are relative to `parseOoc(content).cleanedContent` so callers can rebuild
 * every chunk without storing a second copy of the message.
 */
export function chunkMessageText(content: string): MessageRagChunk[] {
  const clean = parseOoc(content).cleanedContent
  if (clean.length < MIN_CLEAN_CHARS) return []

  const pieces = splitOnLineBoundaries(clean).flatMap(splitOversizedSegment)
  const chunks: MessageRagChunk[] = []
  let groupStart = 0
  let groupEnd = 0

  for (const piece of pieces) {
    const nextEnd = groupEnd + piece.length
    if (groupEnd > groupStart) {
      if (fitsChunk(clean.slice(groupStart, nextEnd))) {
        groupEnd = nextEnd
        continue
      }
      chunks.push({
        start: groupStart,
        end: groupEnd,
        text: clean.slice(groupStart, groupEnd),
      })
    }
    groupStart = groupEnd
    groupEnd = nextEnd
  }

  if (groupEnd > groupStart) {
    chunks.push({
      start: groupStart,
      end: groupEnd,
      text: clean.slice(groupStart, groupEnd),
    })
  }

  if (chunks.length > 1) {
    const last = chunks[chunks.length - 1]!
    if (estimateTextTokens(last.text) < CHUNK_MIN_TOKENS) chunks.pop()
  }

  return chunks.slice(0, CHUNK_MAX_COUNT)
}
