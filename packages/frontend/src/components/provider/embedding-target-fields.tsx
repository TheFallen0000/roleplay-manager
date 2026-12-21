import { useId } from "react"

import type {
  EmbeddingModelsDTO,
} from "@workspace/shared/types/embedding"
import type { ProviderId } from "@workspace/shared/types/provider"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"

import { useTranslation } from "@/lib/hooks/use-translation"

const DISABLED_PROVIDER = "disabled"

const PROVIDER_LABELS: Record<ProviderId, string> = {
  ollama: "Ollama",
  "openai-compatible": "OpenAI-compatible",
}

const MODEL_SUGGESTIONS = [
  "nomic-embed-text",
  "mxbai-embed-large",
  "all-minilm",
]

const modelSlot = (provider: ProviderId): keyof EmbeddingModelsDTO =>
  provider === "ollama" ? "ollama" : "openaiCompatible"

const isProviderId = (value: string): value is ProviderId =>
  value === "ollama" || value === "openai-compatible"

interface EmbeddingTargetFieldsProps {
  provider: ProviderId | null
  models: EmbeddingModelsDTO
  onProviderChange: (provider: ProviderId | null) => void
  onModelChange: (slot: keyof EmbeddingModelsDTO, value: string) => void
}

export function EmbeddingTargetFields({
  provider,
  models,
  onProviderChange,
  onModelChange,
}: EmbeddingTargetFieldsProps) {
  const { t } = useTranslation()
  const modelListId = useId()
  const activeModel = provider ? (models[modelSlot(provider)] ?? "") : ""

  const handleProviderChange = (next: string | null) => {
    if (!next || !isProviderId(next)) {
      onProviderChange(null)
      return
    }
    onProviderChange(next)
  }

  const handleModelChange = (value: string) => {
    if (!provider) return
    onModelChange(modelSlot(provider), value)
  }

  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="embedding-provider">
          {t("providers.embeddingProviderLabel")}
        </FieldLabel>
        <Select
          value={provider ?? DISABLED_PROVIDER}
          onValueChange={handleProviderChange}
        >
          <SelectTrigger id="embedding-provider" className="w-full">
            <SelectValue>
              {provider
                ? PROVIDER_LABELS[provider]
                : t("providers.embeddingDisabled")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={DISABLED_PROVIDER}>
              {t("providers.embeddingDisabled")}
            </SelectItem>
            {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((id) => (
              <SelectItem key={id} value={id}>
                {PROVIDER_LABELS[id]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field>
        <FieldLabel htmlFor="embedding-model">
          {t("providers.embeddingModelLabel")}
        </FieldLabel>
        <Input
          id="embedding-model"
          value={activeModel}
          list={modelListId}
          disabled={!provider}
          placeholder={MODEL_SUGGESTIONS[0]}
          onChange={(event) => handleModelChange(event.target.value)}
        />
        <datalist id={modelListId}>
          {MODEL_SUGGESTIONS.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
        <FieldDescription>
          {t("providers.embeddingModelsHint")}
        </FieldDescription>
      </Field>
    </FieldGroup>
  )
}
