import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const entries = sqliteTable(
  "entries",
  {
    id: text("id").primaryKey(),
    clerkUserId: text("clerk_user_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    mood: text("mood"),
    visibility: text("visibility").notNull().default("private"),
    publishedAt: text("published_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_entries_user_created_at").on(table.clerkUserId, sql`${table.createdAt} desc`),
    index("idx_entries_visibility_published_at").on(table.visibility, sql`${table.publishedAt} desc`),
  ],
);

export const attachments = sqliteTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    clerkUserId: text("clerk_user_id").notNull(),
    entryId: text("entry_id")
      .notNull()
      .references(() => entries.id, { onDelete: "cascade" }),
    blobKey: text("blob_key").notNull(),
    fileName: text("file_name").notNull(),
    mediaType: text("media_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_attachments_entry").on(table.entryId),
    index("idx_attachments_user").on(table.clerkUserId),
  ],
);

export const databaseSchema = { entries, attachments };
export type DatabaseSchema = typeof databaseSchema;

export type Entry = typeof entries.$inferSelect;
export type NewEntry = typeof entries.$inferInsert;
export type Attachment = typeof attachments.$inferSelect;
export type NewAttachment = typeof attachments.$inferInsert;
