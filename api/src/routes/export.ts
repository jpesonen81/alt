import { Hono } from "hono";
import { withDb } from "../db";
import { groupAttachmentsByEntry, listAttachmentsForEntries } from "../db/attachments";
import { listAllEntriesForUser } from "../db/entries";
import { createBlobStore, type StoredBlob } from "../lib/blob";
import { buildDiaryArchive, projectExportEntry } from "../lib/diaryArchive";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { isoTimestamp } from "../lib/ids";
import { logApi } from "../lib/log";
import type { AuthVariables } from "../middleware/auth";

export const exportRoutes = new Hono<{ Bindings: EnvBindings; Variables: AuthVariables }>();

async function readBlobBytes(stored: StoredBlob): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stored.body).arrayBuffer());
}

exportRoutes.get("/", async (c) => {
  const principalId = c.get("principalId");
  const env = getEnv(c.env);
  const owned = await withDb(env, async (db) => {
    const entries = await listAllEntriesForUser(db, principalId);
    const attachments = await listAttachmentsForEntries(
      db,
      entries.map((entry) => entry.id),
    );
    return { entries, attachments };
  });

  const grouped = groupAttachmentsByEntry(owned.attachments);
  const projected = owned.entries.map((entry) =>
    projectExportEntry(entry, grouped.get(entry.id) ?? []),
  );

  const images = new Map<string, Uint8Array>();
  if (owned.attachments.length > 0) {
    const blob = createBlobStore(env);
    for (const attachment of owned.attachments) {
      let stored: StoredBlob | null;
      try {
        stored = await blob.get(attachment.blobKey);
      } catch (error) {
        logApi("warn", "export_blob_read_failed", {
          errorName: error instanceof Error ? error.name : "Error",
        });
        throw new AppError(502, "internal_error", "Could not read diary images for export.");
      }
      if (!stored) {
        logApi("warn", "export_blob_missing", {});
        throw new AppError(404, "not_found", "Image not found.");
      }
      images.set(attachment.id, await readBlobBytes(stored));
    }
  }

  const archive = buildDiaryArchive(projected, images);
  const filename = `munjuttu-diary-${isoTimestamp().slice(0, 10)}.zip`;
  const body = new ArrayBuffer(archive.byteLength);
  new Uint8Array(body).set(archive);
  c.header("Content-Type", "application/zip");
  c.header("Content-Disposition", `attachment; filename="${filename}"`);
  c.header("Cache-Control", "private, no-store");
  return c.body(body);
});

exportRoutes.all("/", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for export.`);
});
