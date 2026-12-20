import { describe, expect, it, vi } from "vitest"

import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"
import type { EmbeddingRuntimeConfig } from "./embedding-config"
import {
  classifyEmbeddingTargetUrl,
  resolveEmbeddingTargetLocality,
} from "./embedding-target-locality"

const config = (
  overrides: Partial<EmbeddingRuntimeConfig> = {},
): EmbeddingRuntimeConfig => ({
  provider: "ollama",
  providerInstanceId: null,
  model: "nomic-embed-text",
  dimension: 8,
  ...overrides,
})

const buildDeps = (params: {
  ollamaBaseUrl?: string
  globalUrl?: string | null
  instanceUrl?: string | null
} = {}) => {
  const instanceUrl = params.instanceUrl ?? null
  const findById = vi.fn(async (id: string) =>
    instanceUrl === null
      ? null
      : {
          id,
          kind: "openai-compatible" as const,
          name: id,
          url: instanceUrl,
          hasApiKey: false,
          apiKey: null,
          createdAt: "2026-11-21T12:00:00.000Z",
          updatedAt: "2026-11-21T12:00:00.000Z",
        },
  )
  const settings = {
    get: vi.fn(async (key: string) =>
      key === "provider_openai_compatible_url"
        ? (params.globalUrl ?? null)
        : null,
    ),
    getMany: vi.fn(async () => ({})),
    set: vi.fn(async () => {}),
    setMany: vi.fn(async () => {}),
  } as unknown as SettingsRepository
  const providerInstanceRepository = {
    list: vi.fn(async () => []),
    findById,
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(async () => {}),
  } as unknown as ProviderInstanceRepository
  return {
    deps: {
      ollamaBaseUrl: params.ollamaBaseUrl ?? "http://localhost:11434",
      settings,
      providerInstanceRepository,
    },
    settings,
    findById,
  }
}

describe("classifyEmbeddingTargetUrl", () => {
  it.each([
    "localhost",
    "127.0.0.1",
    "127.8.8.8",
    "[::1]",
    "10.0.0.5",
    "172.16.0.1",
    "192.168.1.10",
    "169.254.0.1",
    "[fe80::1]",
    "100.64.0.1",
    "foo.local",
    "x.ts.net",
    "a.tailscale.b",
    "localhost:11434",
    "foo.local:11434",
    "127.0.0.1:11434",
    "[::1]:11434",
  ])("classifies %s as local", (url) => {
    expect(classifyEmbeddingTargetUrl(url)).toBe("local")
  })

  it.each([
    "api.openai.com",
    "example.com:443",
    "https://192.0.2.1",
    "",
    null,
    undefined,
  ])("classifies %s as remote", (url) => {
    expect(classifyEmbeddingTargetUrl(url)).toBe("remote")
  })
})

describe("resolveEmbeddingTargetLocality", () => {
  it("uses the effective Ollama base URL", async () => {
    const localDeps = buildDeps({
      ollamaBaseUrl: "http://localhost:11434",
    })
    await expect(
      resolveEmbeddingTargetLocality(config(), localDeps.deps),
    ).resolves.toBe("local")

    const remoteDeps = buildDeps({
      ollamaBaseUrl: "https://ollama.example.com",
    })
    await expect(
      resolveEmbeddingTargetLocality(config(), remoteDeps.deps),
    ).resolves.toBe("remote")
  })

  it("uses the OpenAI-compatible instance URL when an instance is selected", async () => {
    const { deps, findById, settings } = buildDeps({
      globalUrl: "https://api.example.com/v1",
      instanceUrl: "http://192.168.1.20:1234/v1",
    })

    await expect(
      resolveEmbeddingTargetLocality(
        config({
          provider: "openai-compatible",
          providerInstanceId: "inst-1",
        }),
        deps,
      ),
    ).resolves.toBe("local")

    expect(findById).toHaveBeenCalledWith("inst-1")
    expect(settings.get).not.toHaveBeenCalled()
  })

  it("falls back to the global OpenAI-compatible URL without an instance", async () => {
    const { deps, findById, settings } = buildDeps({
      globalUrl: "https://api.openai.com/v1",
    })

    await expect(
      resolveEmbeddingTargetLocality(
        config({ provider: "openai-compatible", providerInstanceId: null }),
        deps,
      ),
    ).resolves.toBe("remote")

    expect(findById).not.toHaveBeenCalled()
    expect(settings.get).toHaveBeenCalledWith(
      "provider_openai_compatible_url",
    )
  })

  it("returns null for a null or incomplete config", async () => {
    const { deps, findById, settings } = buildDeps({
      globalUrl: "https://api.example.com/v1",
    })

    await expect(
      resolveEmbeddingTargetLocality(null, deps),
    ).resolves.toBeNull()
    await expect(
      resolveEmbeddingTargetLocality(
        config({ provider: "unknown-provider" }),
        deps,
      ),
    ).resolves.toBeNull()

    expect(findById).not.toHaveBeenCalled()
    expect(settings.get).not.toHaveBeenCalled()
  })
})
