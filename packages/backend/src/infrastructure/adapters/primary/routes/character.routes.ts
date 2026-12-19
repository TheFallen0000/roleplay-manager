import { Router } from "express"
import { z } from "zod"
import { CHARACTER_ASSET_VARIANTS } from "@workspace/shared/types/image"

import type { CreateCharacterUseCase } from "../../../../application/use-cases/character/create-character.use-case"
import type { GetCharacterUseCase } from "../../../../application/use-cases/character/get-character.use-case"
import type { GetCharacterCardUseCase } from "../../../../application/use-cases/character/get-character-card.use-case"
import type { ListCharactersUseCase } from "../../../../application/use-cases/character/list-characters.use-case"
import type { UpdateCharacterCardUseCase } from "../../../../application/use-cases/character/update-character-card.use-case"
import type { UpdateCharacterUseCase } from "../../../../application/use-cases/character/update-character.use-case"
import type { UpdateCharacterProfileImageUseCase } from "../../../../application/use-cases/character/update-character-profile-image.use-case"
import type { ExportCharacterUseCase } from "../../../../application/use-cases/character/export-character.use-case"
import type { ImportCharacterUseCase } from "../../../../application/use-cases/character/import-character.use-case"
import type { DeleteCharacterUseCase } from "../../../../application/use-cases/character/delete-character.use-case"
import type { ListCharacterVersionsUseCase } from "../../../../application/use-cases/character/list-character-versions.use-case"
import type { UploadCharacterAssetUseCase } from "../../../../application/use-cases/character/upload-character-asset.use-case"
import type { GetCharacterAssetUseCase } from "../../../../application/use-cases/character/get-character-asset.use-case"
import type { ApplySettingsTemplateUseCase } from "../../../../application/use-cases/character/apply-settings-template.use-case"
import { parseMultipartBody } from "../middlewares/multipart"
import { validate } from "../middlewares/validation"
import { resolveRequestLocale } from "../request-locale"

import type { CharacterExport, ExportSection } from "@workspace/shared/types/export"
import {
  ALL_EXPORT_SECTIONS,
  EXPORT_KIND,
  EXPORT_SCHEMA_VERSION,
} from "@workspace/shared/types/export"

const CardSchema = z.object({
  title: z.string().min(1, "Card title is required"),
  content: z.string().min(1, "Card content is required"),
  active: z.boolean().optional(),
})

const MAX_PROMPT_FIELD_LENGTH = 20_000
const MAX_METADATA_LENGTH = 500
const MAX_SHORT_METADATA_LENGTH = 200
const MAX_TAGS = 64
const MAX_ALTERNATE_GREETINGS = 32
const MAX_LIST_ITEM_LENGTH = 2_000

const CharacterCardFieldsSchema = {
  personality: z.string().max(MAX_PROMPT_FIELD_LENGTH).nullable().optional(),
  scenario: z.string().max(MAX_PROMPT_FIELD_LENGTH).nullable().optional(),
  mesExample: z.string().max(MAX_PROMPT_FIELD_LENGTH).nullable().optional(),
  alternateGreetings: z
    .array(z.string().max(MAX_LIST_ITEM_LENGTH))
    .max(MAX_ALTERNATE_GREETINGS)
    .optional(),
  creatorNotes: z.string().max(MAX_METADATA_LENGTH).nullable().optional(),
  tags: z.array(z.string().max(MAX_LIST_ITEM_LENGTH)).max(MAX_TAGS).optional(),
  creator: z.string().max(MAX_SHORT_METADATA_LENGTH).nullable().optional(),
  cardCharacterVersion: z
    .string()
    .max(MAX_SHORT_METADATA_LENGTH)
    .nullable()
    .optional(),
  gender: z.string().max(MAX_SHORT_METADATA_LENGTH).nullable().optional(),
  pronouns: z.string().max(MAX_SHORT_METADATA_LENGTH).nullable().optional(),
  tagline: z.string().max(MAX_METADATA_LENGTH).nullable().optional(),
  systemPrompt: z.string().max(MAX_PROMPT_FIELD_LENGTH).nullable().optional(),
  postHistoryInstructions: z
    .string()
    .max(MAX_PROMPT_FIELD_LENGTH)
    .nullable()
    .optional(),
  extensions: z.unknown().optional(),
  unknownFields: z.unknown().optional(),
  unknownRootFields: z.unknown().optional(),
}

const ListCharactersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
})

const GetCharacterCardQuerySchema = z.object({
  spec: z.enum(["v2", "v3"]).optional(),
  versionId: z.string().optional(),
})

const CreateCharacterSchema = z.object({
  name: z.string().min(1, "Name is required"),
  subtitle: z.string().nullable().optional(),
  profileImageAssetId: z.string().nullable().optional(),
  description: z.string().min(1, "Description is required"),
  instructions: z.string().nullable().optional(),
  greeting: z.string().min(1, "Greeting is required"),
  cards: z.array(CardSchema).optional(),
  lorebookVersionId: z.string().nullable().optional(),
  ...CharacterCardFieldsSchema,
  lorebook: z
    .object({
      format: z.enum(["ccv3", "st-native"]),
      payload: z.string(),
    })
    .optional(),
})

const UpdateCardSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1, "Card title is required"),
  content: z.string().min(1, "Card content is required"),
  position: z.number().int().min(0),
  active: z.boolean().optional(),
})

const UpdateCharacterSchema = z.object({
  name: z.string().min(1).optional(),
  subtitle: z.string().nullable().optional(),
  profileImageAssetId: z.string().nullable().optional(),
  description: z.string().min(1).optional(),
  instructions: z.string().nullable().optional(),
  greeting: z.string().min(1).optional(),
  cards: z.array(UpdateCardSchema).optional(),
  lorebookVersionId: z.string().nullable().optional(),
  ...CharacterCardFieldsSchema,
})

const UpdateCharacterProfileImageSchema = z.object({
  profileImageAssetId: z.string().nullable(),
})

const ExportCharacterSchema = z.object({
  sections: z
    // Derived from the shared list so a new section can never be rejected here:
    // the hand-written enum drifted once (conversations.images entered the
    // types in S31 but not this schema).
    .array(z.enum(ALL_EXPORT_SECTIONS as [ExportSection, ...ExportSection[]]))
    .min(1, "At least one section is required"),
  includeProfileImageBase64: z.boolean().optional(),
})

const ImportCharacterSchema = z.looseObject({
  kind: z.string(),
  schemaVersion: z.number(),
  character: z.looseObject({
    name: z.string().min(1, "Character name is required"),
  }),
})

const ExportSettingsSchema = z.object({
  model: z.string().nullable(),
  provider: z.string().nullable(),
  providerInstanceId: z.string().nullable(),
  recentMessageCount: z.number(),
  summaryFrequency: z.number(),
  contextWindow: z.number().int().min(1).nullable().optional(),
  workingWindow: z.number().int().min(1).nullable().optional(),
  compactionThreshold: z.number().int().min(1).max(100).optional(),
  compactionThresholdExplicit: z.boolean().optional(),
  // Overrides are intentionally not range/integer-validated here (unlike the
  // PATCH): the settings template clamps via the use case without failing, so an
  // out-of-range or fractional override must not 400.
  memoryOverride: z.number().nullable().optional(),
  summaryOutputOverride: z.number().nullable().optional(),
  summaryMemoryOverride: z.number().nullable().optional(),
  temperature: z.number(),
  maxTokens: z.number(),
  topP: z.number(),
  frequencyPenalty: z.number(),
  presencePenalty: z.number(),
  stopSequences: z.array(z.string()),
  memoryProposalMode: z.enum(["auto", "manual"]),
  memoryDecayMode: z.enum(["manual", "silent", "off"]),
  memoryDecayThreshold: z.number(),
  memoryDecayAgeThreshold: z.number(),
  memoryDecaySpeed: z.number(),
  messageStyle: z.enum(["bubble", "document", "novel"]),
  characterDialogueColor: z.string().nullable(),
  userDialogueColor: z.string().nullable(),
  customProfileImageAssetId: z.string().nullable(),
})

const ApplySettingsTemplateSchema = z.looseObject({
  kind: z.literal(EXPORT_KIND),
  schemaVersion: z.literal(EXPORT_SCHEMA_VERSION),
  standaloneSettings: ExportSettingsSchema.partial(),
  standaloneSettingsImage: z
    .object({
      assetId: z.string(),
      mimeType: z.string(),
      base64: z.string(),
    })
    .optional(),
})

export const buildCharacterRouter = (deps: {
  createCharacter: CreateCharacterUseCase
  getCharacter: GetCharacterUseCase
  getCharacterCard?: GetCharacterCardUseCase
  updateCharacterCard?: UpdateCharacterCardUseCase
  listCharacters: ListCharactersUseCase
  updateCharacter: UpdateCharacterUseCase
  updateCharacterProfileImage: UpdateCharacterProfileImageUseCase
  exportCharacter: ExportCharacterUseCase
  importCharacter: ImportCharacterUseCase
  deleteCharacter: DeleteCharacterUseCase
  listCharacterVersions: ListCharacterVersionsUseCase
  uploadCharacterAsset: UploadCharacterAssetUseCase
  getCharacterAsset: GetCharacterAssetUseCase
  applySettingsTemplate: ApplySettingsTemplateUseCase
  maxProfileImageBytes: number
}): Router => {
  const router = Router()

  router.post("/characters", async (req, res, next) => {
    try {
      const input = CreateCharacterSchema.parse(req.body)
      const result = await deps.createCharacter.execute(input)
      res.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.get(
    "/characters",
    validate(ListCharactersQuerySchema, "query"),
    async (req, res, next) => {
      try {
        const { limit, offset } = req.query as z.infer<
          typeof ListCharactersQuerySchema
        >
        if (limit === undefined && offset === undefined) {
          res.json(await deps.listCharacters.execute())
          return
        }
        res.json(
          await deps.listCharacters.executePage({
            limit: limit ?? 60,
            offset: offset ?? 0,
          }),
        )
      } catch (error) {
        next(error)
      }
    },
  )

  router.get("/characters/:id/card", async (req, res, next) => {
    try {
      const { spec, versionId } = GetCharacterCardQuerySchema.parse(req.query)
      const result = await deps.getCharacterCard!.execute({
        characterId: req.params.id,
        spec: spec ?? "v3",
        ...(versionId ? { versionId } : {}),
      })
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.put("/characters/:id/card", async (req, res, next) => {
    try {
      const result = await deps.updateCharacterCard!.execute({
        characterId: req.params.id,
        payload: req.body,
        locale: resolveRequestLocale(req.header("accept-language")),
      })
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.get("/characters/:id", async (req, res, next) => {
    try {
      const result = await deps.getCharacter.execute(req.params.id)
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.put("/characters/:id", async (req, res, next) => {
    try {
      const input = UpdateCharacterSchema.parse(req.body)
      const result = await deps.updateCharacter.execute(req.params.id, input)
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.patch("/characters/:id/profile-image", async (req, res, next) => {
    try {
      const { profileImageAssetId } = UpdateCharacterProfileImageSchema.parse(req.body)
      const result = await deps.updateCharacterProfileImage.execute(
        req.params.id,
        profileImageAssetId,
      )
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post("/characters/:id/exports", async (req, res, next) => {
    try {
      const input = ExportCharacterSchema.parse(req.body)
      const result = await deps.exportCharacter.execute({
        characterId: req.params.id,
        sections: input.sections,
        includeProfileImageBase64: input.includeProfileImageBase64,
      })
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post("/characters/imports", async (req, res, next) => {
    try {
      const payload = ImportCharacterSchema.parse(req.body)
      const result = await deps.importCharacter.execute({
        payload: payload as unknown as CharacterExport,
      })
      res.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post("/characters/:id/settings-imports", async (req, res, next) => {
    try {
      const input = ApplySettingsTemplateSchema.parse(req.body)
      const result = await deps.applySettingsTemplate.execute({
        characterId: req.params.id,
        settings: input.standaloneSettings,
        image: input.standaloneSettingsImage,
      })
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.delete("/characters/:id", async (req, res, next) => {
    try {
      await deps.deleteCharacter.execute(req.params.id)
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  router.get("/characters/:id/versions", async (req, res, next) => {
    try {
      const result = await deps.listCharacterVersions.execute(req.params.id)
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post("/characters/:id/assets", async (req, res, next) => {
    try {
      const parsed = await parseMultipartBody(req, deps.maxProfileImageBytes)
      const result = await deps.uploadCharacterAsset.execute({
        characterId: req.params.id,
        mimeType: parsed.mimeType,
        sizeBytes: parsed.data.length,
        data: parsed.data,
      })
      res.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.get("/characters/:id/assets/:assetId", async (req, res, next) => {
    try {
      const variant = z
        .enum(CHARACTER_ASSET_VARIANTS)
        .optional()
        .parse(req.query.variant)
      const result = await deps.getCharacterAsset.execute({
        assetId: req.params.assetId,
        variant,
      })
      res.setHeader(
        "Content-Type",
        result.isVariant ? "image/webp" : result.asset.mimeType,
      )
      res.setHeader(
        "Cache-Control",
        result.isVariant
          ? "private, max-age=31536000, immutable"
          : "private, max-age=300",
      )
      res.setHeader("X-Content-Type-Options", "nosniff")
      result.stream.pipe(res)
    } catch (error) {
      next(error)
    }
  })

  return router
}
