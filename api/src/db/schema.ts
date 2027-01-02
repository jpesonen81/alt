import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const principals = sqliteTable(
  "principals",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    username: text("username"),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at"),
    payload: text("payload"),
  },
  (table) => [
    uniqueIndex("idx_principals_username").on(table.username),
    index("idx_principals_expires_at").on(table.expiresAt),
  ],
);

export const passwordCredentials = sqliteTable("password_credentials", {
  principalId: text("principal_id")
    .primaryKey()
    .references(() => principals.id),
  salt: text("salt").notNull(),
  hash: text("hash").notNull(),
  iterations: integer("iterations").notNull(),
  createdAt: text("created_at").notNull(),
});

export const identities = sqliteTable(
  "identities",
  {
    id: text("id").primaryKey(),
    principalId: text("principal_id")
      .notNull()
      .references(() => principals.id),
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_identities_provider_subject").on(table.provider, table.subject),
    index("idx_identities_principal").on(table.principalId),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    principalId: text("principal_id")
      .notNull()
      .references(() => principals.id),
    tokenHash: text("token_hash").notNull(),
    expiresAt: text("expires_at").notNull(),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_sessions_token_hash").on(table.tokenHash),
    index("idx_sessions_principal").on(table.principalId),
  ],
);

export const entries = sqliteTable(
  "entries",
  {
    id: text("id").primaryKey(),
    ownerPrincipalId: text("owner_principal_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    mood: text("mood"),
    visibility: text("visibility").notNull().default("private"),
    showAuthor: integer("show_author", { mode: "boolean" }).notNull().default(false),
    publishedAt: text("published_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    idempotencyKeyHash: text("idempotency_key_hash"),
    idempotencyRequestHash: text("idempotency_request_hash"),
  },
  (table) => [
    index("idx_entries_owner_created_at").on(table.ownerPrincipalId, sql`${table.createdAt} desc`),
    index("idx_entries_visibility_published_at").on(table.visibility, sql`${table.publishedAt} desc`),
    uniqueIndex("idx_entries_owner_idempotency_key").on(
      table.ownerPrincipalId,
      table.idempotencyKeyHash,
    ),
  ],
);

export const relationships = sqliteTable(
  "relationships",
  {
    id: text("id").primaryKey(),
    fromPrincipalId: text("from_principal_id")
      .notNull()
      .references(() => principals.id),
    toPrincipalId: text("to_principal_id")
      .notNull()
      .references(() => principals.id),
    kind: text("kind").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_relationships_from_to_kind").on(
      table.fromPrincipalId,
      table.toPrincipalId,
      table.kind,
    ),
    index("idx_relationships_to_kind").on(table.toPrincipalId, table.kind),
  ],
);

export const attachments = sqliteTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    ownerPrincipalId: text("owner_principal_id").notNull(),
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
    index("idx_attachments_owner").on(table.ownerPrincipalId),
  ],
);

export const databaseSchema = {
  principals,
  identities,
  sessions,
  passwordCredentials,
  entries,
  attachments,
  relationships,
};
export type DatabaseSchema = typeof databaseSchema;

export type Principal = typeof principals.$inferSelect;
export type NewPrincipal = typeof principals.$inferInsert;
export type Identity = typeof identities.$inferSelect;
export type NewIdentity = typeof identities.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type Entry = typeof entries.$inferSelect;
export type NewEntry = typeof entries.$inferInsert;
export type Attachment = typeof attachments.$inferSelect;
export type NewAttachment = typeof attachments.$inferInsert;
export type Relationship = typeof relationships.$inferSelect;
export type NewRelationship = typeof relationships.$inferInsert;
export type PasswordCredential = typeof passwordCredentials.$inferSelect;
export type NewPasswordCredential = typeof passwordCredentials.$inferInsert;
