import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import { parseOoc } from "@workspace/shared/lib/ooc-parser"
import { estimateTextTokens } from "@workspace/shared/lib/token-estimate"
import {
  MESSAGE_RAG_BUDGET,
  MESSAGE_RAG_CANDIDATE_CAP,
  MESSAGE_RAG_REMOTE_LIMIT,
  MESSAGE_RAG_THRESHOLD,
  MESSAGE_RAG_VERSION,
  chunkMessageText,
  clampMessageRagRemoteLimit,
} from "@workspace/shared/lib/message-rag"

const paragraph = (chars: number): string => "a".repeat(chars)

describe("shared message RAG constants", () => {
  it("exposes the exact approved constants", () => {
    expect(MESSAGE_RAG_BUDGET).toEqual({
      ratio: 0.1,
      min: 256,
      max: 2048,
      fallback: 512,
    })
    expect(MESSAGE_RAG_THRESHOLD).toBe(0.55)
    expect(MESSAGE_RAG_REMOTE_LIMIT).toEqual({ min: 1, max: 10000, default: 200 })
    expect(MESSAGE_RAG_VERSION).toBe(1)
    expect(MESSAGE_RAG_CANDIDATE_CAP).toBe(500)
  })

  it.each([
    [0, 1],
    [-5, 1],
    [999999, 10000],
    [250, 250],
    [1, 1],
    [10000, 10000],
  ])("clamps remote limit %s to %s", (raw, expected) => {
    expect(clampMessageRagRemoteLimit(raw)).toBe(expected)
  })
})

describe("shared message RAG chunker", () => {
  it("returns one chunk covering the whole cleaned message when it fits", () => {
    const content = paragraph(80)
    const chunks = chunkMessageText(content)

    expect(chunks).toEqual([{ start: 0, end: content.length, text: content }])
  })

  it("returns zero chunks for a cleaned message shorter than 32 characters", () => {
    expect(chunkMessageText(paragraph(31))).toEqual([])
  })

  it("accepts a cleaned message of exactly 32 characters", () => {
    const content = paragraph(32)
    expect(chunkMessageText(content)).toEqual([
      { start: 0, end: 32, text: content },
    ])
  })

  it("strips OOC markers and reports offsets over the cleaned content", () => {
    const clean = paragraph(48)
    const raw = `// oculto // ${clean} // nota final //`
    const cleaned = parseOoc(raw).cleanedContent
    const chunks = chunkMessageText(raw)

    expect(cleaned).toBe(clean)
    expect(chunks).toEqual([{ start: 0, end: clean.length, text: clean }])
    expect(chunks[0]?.text).not.toContain("//")
  })

  it("splits messages over the token target on paragraph boundaries without overlap", () => {
    const parts = [paragraph(409), paragraph(409), paragraph(409)]
    const content = parts.join("\n\n")
    const cleaned = parseOoc(content).cleanedContent
    const chunks = chunkMessageText(content)

    expect(chunks.length).toBeGreaterThanOrEqual(2)
    expect(chunks[0]?.start).toBe(0)
    expect(chunks[chunks.length - 1]?.end).toBe(cleaned.length)
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index]!
      expect(chunk.text).toBe(cleaned.slice(chunk.start, chunk.end))
      expect(estimateTextTokens(chunk.text)).toBeLessThanOrEqual(256)
      if (index > 0) {
        expect(chunk.start).toBe(chunks[index - 1]!.end)
      }
    }
  })

  it("discards a trailing residual smaller than 16 tokens", () => {
    const main = paragraph(695)
    const content = `${main}\nbreve`
    const chunks = chunkMessageText(content)

    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.text.trim()).toBe(main)
    expect(chunks[0]?.text).not.toContain("breve")
  })

  it("caps a very long message at 8 chunks", () => {
    const content = Array.from({ length: 9 }, () => paragraph(656)).join("\n\n")
    const chunks = chunkMessageText(content)

    expect(chunks).toHaveLength(8)
    for (let index = 1; index < chunks.length; index += 1) {
      expect(chunks[index]!.start).toBe(chunks[index - 1]!.end)
    }
  })

  it("is deterministic across repeated calls", () => {
    const content = [paragraph(409), paragraph(409), paragraph(409)].join("\n\n")
    expect(chunkMessageText(content)).toEqual(chunkMessageText(content))
  })

  it("keeps node:crypto out of the shared module", () => {
    const source = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../../shared/src/lib/message-rag.ts",
          import.meta.url,
        ),
      ),
      "utf8",
    )
    expect(source).not.toContain("node:crypto")
  })
})
