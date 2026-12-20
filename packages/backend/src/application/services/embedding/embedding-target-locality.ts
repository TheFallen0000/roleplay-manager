import type { EmbeddingTargetLocality } from "@workspace/shared/types/embedding"

import type { ProviderInstanceRepository } from "../../../domain/ports/provider-instance.repository"
import type { SettingsRepository } from "../../../domain/ports/settings.repository"

import type { EmbeddingRuntimeConfig } from "./embedding-config"
import { isProviderId } from "./embedding-config"

export interface EmbeddingTargetLocalityDeps {
  ollamaBaseUrl: string
  settings: SettingsRepository
  providerInstanceRepository: ProviderInstanceRepository
}

const parseHostname = (url: string): string | null => {
  const trimmed = url.trim()
  if (!trimmed) return null
  // A scheme-less "host:port" parses as a URL scheme with an empty hostname,
  // so only trust an explicit "://" and treat everything else as an authority.
  const candidate = trimmed.includes("://") ? trimmed : `http://${trimmed}`
  try {
    return new URL(candidate).hostname.toLowerCase()
  } catch {
    return null
  }
}

const isLocalIpv4 = (hostname: string): boolean => {
  const parts = hostname.split(".")
  if (parts.length !== 4) return false
  if (
    !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  ) {
    return false
  }
  const [a, b] = parts.map(Number) as [number, number, number, number]
  if (a === 127 || a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

const isLocalIpv6 = (rawHostname: string): boolean => {
  const hostname = rawHostname.replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase()
  if (hostname === "::1" || hostname === "::") return true
  if (hostname.includes(".")) {
    const lastColons = hostname.lastIndexOf(":")
    const mapped = hostname.slice(lastColons + 1)
    return isLocalIpv4(mapped)
  }
  const firstGroup = hostname.split(":")[0] ?? ""
  if (!/^[0-9a-f]{1,4}$/.test(firstGroup)) return false
  const value = Number.parseInt(firstGroup, 16)
  return value >= 0xfe80 && value <= 0xfebf
}

const isLocalHostname = (hostname: string): boolean => {
  const normalized = hostname.replace(/\.$/, "")
  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return true
  }
  if (normalized.endsWith(".local")) return true
  if (normalized.endsWith(".ts.net")) return true
  if (normalized.split(".").some((label) => label.includes("tailscale"))) {
    return true
  }
  return false
}

export const classifyEmbeddingTargetUrl = (
  url: string | null | undefined,
): EmbeddingTargetLocality => {
  if (url === null || url === undefined) return "remote"
  const hostname = parseHostname(url)
  if (!hostname) return "remote"

  const bare = hostname.replace(/^\[|\]$/g, "")
  if (isLocalHostname(bare)) return "local"
  if (isLocalIpv4(bare)) return "local"
  if (bare.includes(":") && isLocalIpv6(hostname)) return "local"
  return "remote"
}

export const resolveEmbeddingTargetLocality = async (
  config: EmbeddingRuntimeConfig | null,
  deps: EmbeddingTargetLocalityDeps,
): Promise<EmbeddingTargetLocality | null> => {
  if (!config || !isProviderId(config.provider)) return null

  if (config.provider === "ollama") {
    return classifyEmbeddingTargetUrl(deps.ollamaBaseUrl)
  }

  if (config.providerInstanceId) {
    const instance = await deps.providerInstanceRepository.findById(
      config.providerInstanceId,
    )
    if (!instance) return null
    return classifyEmbeddingTargetUrl(instance.url)
  }

  const globalUrl = await deps.settings.get("provider_openai_compatible_url")
  return classifyEmbeddingTargetUrl(globalUrl)
}
