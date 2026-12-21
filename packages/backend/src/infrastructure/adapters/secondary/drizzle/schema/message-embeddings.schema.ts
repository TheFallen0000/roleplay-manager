import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

import { conversations } from "./conversations.schema"
import { messages } from "./messages.schema"

export const messageEmbeddings = sqliteTable(
  "message_embeddings",
  {
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    startOffset: integer("start_offset").notNull(),
    endOffset: integer("end_offset").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    dimension: integer("dimension").notNull(),
    vector: blob("vector", { mode: "buffer" }).notNull(),
    textHash: text("text_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.messageId, table.chunkIndex] }),
    conversationTargetIdx: index(
      "message_embeddings_conversation_target_idx",
    ).on(
      table.conversationId,
      table.provider,
      table.model,
      table.dimension,
    ),
  }),
)
