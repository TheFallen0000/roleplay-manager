import { Router } from "express"
import { z } from "zod"

import type {
  ConfigureEmbeddingInput,
  ReindexEmbeddingsResultDTO,
  ReindexMessageRagResultDTO,
} from "@workspace/shared/types/embedding"
import {
  EMBEDDING_REINDEX_REMOTE_LIMIT,
  EMBEDDING_RETRY,
} from "@workspace/shared/lib/embedding-guardrails"
import { MESSAGE_RAG_REMOTE_LIMIT } from "@workspace/shared/lib/message-rag"

import type { ConfigureEmbeddingUseCase } from "../../../../application/use-cases/memory/configure-embedding.use-case"
import type { GetEmbeddingConfigUseCase } from "../../../../application/use-cases/memory/get-embedding-config.use-case"
import { validate } from "../middlewares/validation"

const ConfigureEmbeddingBodySchema = z.object({
  provider: z.enum(["ollama", "openai-compatible"]).nullable(),
  providerInstanceId: z.string().nullable().optional(),
  models: z
    .object({
      ollama: z.string().optional(),
      openaiCompatible: z.string().optional(),
    })
    .optional(),
  retry: z
    .object({
      enabled: z.boolean().optional(),
      maxAttempts: z
        .number()
        .int()
        .min(EMBEDDING_RETRY.minMaxAttempts)
        .max(EMBEDDING_RETRY.maxMaxAttempts)
        .optional(),
    })
    .optional(),
  remoteReindexLimit: z
    .number()
    .int()
    .min(EMBEDDING_REINDEX_REMOTE_LIMIT.min)
    .max(EMBEDDING_REINDEX_REMOTE_LIMIT.max)
    .optional(),
  confirmRemoteReindex: z.boolean().optional(),
  messageRag: z
    .object({
      enabled: z.boolean().optional(),
      remoteMessageLimit: z
        .number()
        .int()
        .min(MESSAGE_RAG_REMOTE_LIMIT.min)
        .max(MESSAGE_RAG_REMOTE_LIMIT.max)
        .optional(),
      confirmRemoteMessageRag: z.boolean().optional(),
    })
    .optional(),
})

export const buildSettingsEmbeddingRouter = (deps: {
  getEmbeddingConfig: GetEmbeddingConfigUseCase
  configureEmbedding: ConfigureEmbeddingUseCase
  embeddingReindex: {
    runNow: () => Promise<ReindexEmbeddingsResultDTO>
  }
  messageRagReindex: {
    runNow: () => Promise<ReindexMessageRagResultDTO>
  }
}): Router => {
  const router = Router()

  router.get("/embeddings", async (_req, res, next) => {
    try {
      res.json(await deps.getEmbeddingConfig.execute())
    } catch (error) {
      next(error)
    }
  })

  router.put(
    "/embeddings",
    validate(ConfigureEmbeddingBodySchema),
    async (req, res, next) => {
      try {
        const body = req.body as z.infer<typeof ConfigureEmbeddingBodySchema>
        const input: ConfigureEmbeddingInput = {
          provider: body.provider,
          providerInstanceId: body.providerInstanceId ?? null,
          models: body.models ?? {},
          ...(body.retry !== undefined ? { retry: body.retry } : {}),
          ...(body.remoteReindexLimit !== undefined
            ? { remoteReindexLimit: body.remoteReindexLimit }
            : {}),
          ...(body.confirmRemoteReindex !== undefined
            ? { confirmRemoteReindex: body.confirmRemoteReindex }
            : {}),
          ...(body.messageRag !== undefined
            ? { messageRag: body.messageRag }
            : {}),
        }
        await deps.configureEmbedding.execute(input)
        // The response is always the public DTO: it never echoes an API key.
        res.json(await deps.getEmbeddingConfig.execute())
      } catch (error) {
        next(error)
      }
    },
  )

  router.post("/embeddings/reindex", async (_req, res, next) => {
    try {
      res.json(await deps.embeddingReindex.runNow())
    } catch (error) {
      next(error)
    }
  })

  router.post("/embeddings/message-rag/reindex", async (_req, res, next) => {
    try {
      res.json(await deps.messageRagReindex.runNow())
    } catch (error) {
      next(error)
    }
  })

  return router
}
