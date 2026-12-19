import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { sql } from "drizzle-orm"

import { characterVersions } from "./character-versions.schema"
import { providerInstances } from "./provider-instances.schema"
import { playerCharacters } from "./player-characters.schema"

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    versionId: text("version_id")
      .notNull()
      .references(() => characterVersions.id, { onDelete: "cascade" }),
    title: text("title"),
    titleSource: text("title_source", { enum: ["auto", "manual"] }),
    model: text("model"),
    provider: text("provider"),
    providerInstanceId: text("provider_instance_id").references(
      () => providerInstances.id,
      { onDelete: "set null" },
    ),
    recentMessageCount: integer("recent_message_count").default(10),
    summaryFrequency: integer("summary_frequency").default(20),
    contextWindow: integer("context_window"),
    workingWindow: integer("working_window"),
    compactionThreshold: integer("compaction_threshold").default(80),
    compactionThresholdExplicit: integer("compaction_threshold_explicit")
      .notNull()
      .default(0),
    memoryOverride: integer("memory_override"),
    summaryOutputOverride: integer("summary_output_override"),
    summaryMemoryOverride: integer("summary_memory_override"),
    contextPolicy: text("context_policy", {
      enum: ["fast", "balanced", "deep"],
    })
      .notNull()
      .default("balanced"),
    temperature: real("temperature").default(0.7),
    maxTokens: integer("max_tokens").default(2048),
    topP: real("top_p").default(0.9),
    frequencyPenalty: real("frequency_penalty").default(0),
    presencePenalty: real("presence_penalty").default(0),
    stopSequences: text("stop_sequences", { mode: "json" })
      .$type<string[]>()
      .default(sql`'[]'`),
    memoryProposalMode: text("memory_proposal_mode", {
      enum: ["auto", "manual"],
    })
      .notNull()
      .default("auto"),
    customProfileImageAssetId: text("custom_profile_image_asset_id"),
    backgroundImageAssetId: text("background_image_asset_id"),
    backgroundFit: text("background_fit", { enum: ["cover", "contain"] })
      .notNull()
      .default("cover"),
    backgroundScrim: integer("background_scrim").notNull().default(0),
    messageStyle: text("message_style", { enum: ["bubble", "document", "novel"] })
      .notNull()
      .default("bubble"),
    characterDialogueColor: text("character_dialogue_color"),
    userDialogueColor: text("user_dialogue_color"),
    playerCharacterId: text("player_character_id").references(
      () => playerCharacters.id,
      { onDelete: "set null" },
    ),
    memoryDecayMode: text("memory_decay_mode", {
      enum: ["silent", "manual", "off"],
    })
      .notNull()
      .default("silent"),
    memoryDecayThreshold: integer("memory_decay_threshold").notNull().default(3),
    memoryDecayAgeThreshold: integer("memory_decay_age_threshold").notNull().default(30),
    memoryDecaySpeed: integer("memory_decay_speed").notNull().default(10),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (table) => ({
    updatedAtIdx: index("conversations_updated_at_idx").on(table.updatedAt),
    versionIdIdx: index("conversations_version_id_idx").on(table.versionId),
    providerInstanceIdx: index("conversations_provider_instance_idx").on(
      table.providerInstanceId,
    ),
  }),
)
