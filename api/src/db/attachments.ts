import { and, asc, eq, inArray } from "drizzle-orm";
import { attachments, type Attachment, type NewAttachment } from "./schema";
import type { EntryDatabase } from "./entries";

export type AttachmentSummary = {
  id: string;
  mediaType: string;
  byteSize: number;
  createdAt: string;
};

export function toAttachmentSummary(attachment: Attachment): AttachmentSummary {
  return {
    id: attachment.id,
    mediaType: attachment.mediaType,
    byteSize: attachment.byteSize,
    createdAt: attachment.createdAt,
  };
}

export async function listAttachmentsForEntry(
  db: EntryDatabase,
  entryId: string,
): Promise<Attachment[]> {
  return db
    .select()
    .from(attachments)
    .where(eq(attachments.entryId, entryId))
    .orderBy(asc(attachments.createdAt), asc(attachments.id));
}

/** SQLite host-parameter budget is ~32k; stay well under that per statement. */
export const ATTACHMENT_IN_QUERY_LIMIT = 500;

export async function listAttachmentsForEntries(
  db: EntryDatabase,
  entryIds: string[],
): Promise<Attachment[]> {
  if (entryIds.length === 0) return [];
  const items: Attachment[] = [];
  for (let offset = 0; offset < entryIds.length; offset += ATTACHMENT_IN_QUERY_LIMIT) {
    const chunk = entryIds.slice(offset, offset + ATTACHMENT_IN_QUERY_LIMIT);
    items.push(
      ...(await db
        .select()
        .from(attachments)
        .where(inArray(attachments.entryId, chunk))
        .orderBy(asc(attachments.createdAt), asc(attachments.id))),
    );
  }
  if (entryIds.length <= ATTACHMENT_IN_QUERY_LIMIT) return items;
  items.sort((left, right) => {
    if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? -1 : 1;
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  });
  return items;
}

export async function countAttachmentsForEntry(
  db: EntryDatabase,
  entryId: string,
): Promise<number> {
  const rows = await db
    .select({ id: attachments.id })
    .from(attachments)
    .where(eq(attachments.entryId, entryId));
  return rows.length;
}

export async function createAttachment(
  db: EntryDatabase,
  input: NewAttachment,
): Promise<Attachment> {
  const [attachment] = await db.insert(attachments).values(input).returning();
  return attachment;
}

export async function getAttachmentForEntry(
  db: EntryDatabase,
  entryId: string,
  attachmentId: string,
): Promise<Attachment | undefined> {
  const [attachment] = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.entryId, entryId)))
    .limit(1);
  return attachment;
}

export async function deleteAttachmentForEntry(
  db: EntryDatabase,
  entryId: string,
  attachmentId: string,
): Promise<Attachment | undefined> {
  const [attachment] = await db
    .delete(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.entryId, entryId)))
    .returning();
  return attachment;
}

export function groupAttachmentsByEntry(items: Attachment[]): Map<string, Attachment[]> {
  const grouped = new Map<string, Attachment[]>();
  for (const item of items) {
    const current = grouped.get(item.entryId);
    if (current) current.push(item);
    else grouped.set(item.entryId, [item]);
  }
  return grouped;
}
