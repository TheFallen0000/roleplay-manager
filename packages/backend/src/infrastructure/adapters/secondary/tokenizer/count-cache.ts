import type { TokenizerFamily } from "@workspace/shared/types/tokenizer"

const DEFAULT_MAX_ENTRIES = 512

/** Bounded LRU cache for exact token counts, keyed by family plus text. */
export class TokenCountCache {
  private readonly entries = new Map<string, number>()

  constructor(private readonly maxEntries = DEFAULT_MAX_ENTRIES) {}

  get(family: TokenizerFamily, text: string): number | null {
    const key = countCacheKey(family, text)
    const cached = this.entries.get(key)
    if (cached === undefined) return null

    this.entries.delete(key)
    this.entries.set(key, cached)
    return cached
  }

  set(family: TokenizerFamily, text: string, tokens: number): void {
    const key = countCacheKey(family, text)
    this.entries.delete(key)
    this.entries.set(key, tokens)

    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      this.entries.delete(oldest.value)
    }
  }
}

const countCacheKey = (family: TokenizerFamily, text: string): string =>
  `${family}\u0000${text}`
