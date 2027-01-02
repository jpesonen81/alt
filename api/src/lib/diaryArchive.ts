import type { Attachment, Entry } from "../db/schema";
import { AppError } from "./errors";
import { createStoredZip, storedZipByteLength, type ZipInput } from "./zip";

const textEncoder = new TextEncoder();

export const MAX_EXPORT_ARCHIVE_BYTES = 32 * 1024 * 1024;

export type ExportAttachment = {
  id: string;
  media_type: string;
  byte_size: number;
  created_at: string;
};

export type ExportEntry = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  visibility: string;
  show_author: boolean;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  attachments: ExportAttachment[];
};

export function archivePathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function imageArchivePath(entryId: string, attachmentId: string): string {
  return `images/${archivePathSegment(entryId)}/${archivePathSegment(attachmentId)}.webp`;
}

export function projectExportEntry(entry: Entry, items: Attachment[]): ExportEntry {
  return {
    id: entry.id,
    title: entry.title,
    body: entry.body,
    mood: entry.mood,
    visibility: entry.visibility,
    show_author: entry.showAuthor,
    published_at: entry.publishedAt,
    created_at: entry.createdAt,
    updated_at: entry.updatedAt,
    attachments: items.map((item) => ({
      id: item.id,
      media_type: item.mediaType,
      byte_size: item.byteSize,
      created_at: item.createdAt,
    })),
  };
}

function archiveJsonFiles(entries: ExportEntry[]): ZipInput[] {
  return [
    {
      name: "manifest.json",
      data: JSON.stringify(
        {
          format: "munjuttu-diary",
          version: 1,
          entries: entries.map((entry) => ({
            id: entry.id,
            attachments: entry.attachments.map((attachment) => ({
              id: attachment.id,
              path: imageArchivePath(entry.id, attachment.id),
            })),
          })),
        },
        null,
        2,
      ),
    },
    {
      name: "entries.json",
      data: JSON.stringify({ entries }, null, 2),
    },
  ];
}

function utf8ByteLength(data: ZipInput["data"]): number {
  return typeof data === "string" ? textEncoder.encode(data).byteLength : data.byteLength;
}

export function assertDiaryArchiveWithinLimit(
  entries: ExportEntry[],
  imageByteLengths: ReadonlyMap<string, number>,
  maxBytes = MAX_EXPORT_ARCHIVE_BYTES,
): void {
  const sizes = archiveJsonFiles(entries).map((file) => ({
    name: file.name,
    byteLength: utf8ByteLength(file.data),
  }));
  if (storedZipByteLength(sizes) > maxBytes) {
    throw new AppError(413, "payload_too_large", "Diary archive is too large to download.");
  }
  for (const entry of entries) {
    for (const attachment of entry.attachments) {
      const byteLength = imageByteLengths.get(attachment.id);
      if (byteLength === undefined) {
        throw new AppError(404, "not_found", "Image not found.");
      }
      sizes.push({
        name: imageArchivePath(entry.id, attachment.id),
        byteLength,
      });
      if (storedZipByteLength(sizes) > maxBytes) {
        throw new AppError(413, "payload_too_large", "Diary archive is too large to download.");
      }
    }
  }
}

export function buildDiaryArchive(
  entries: ExportEntry[],
  images: ReadonlyMap<string, Uint8Array>,
  maxBytes = MAX_EXPORT_ARCHIVE_BYTES,
): Uint8Array {
  const files = archiveJsonFiles(entries);
  const imageByteLengths = new Map<string, number>();
  for (const [id, image] of images) {
    imageByteLengths.set(id, image.byteLength);
  }
  assertDiaryArchiveWithinLimit(entries, imageByteLengths, maxBytes);

  for (const entry of entries) {
    for (const attachment of entry.attachments) {
      const image = images.get(attachment.id);
      if (!image) {
        throw new AppError(404, "not_found", "Image not found.");
      }
      files.push({
        name: imageArchivePath(entry.id, attachment.id),
        data: image,
      });
    }
  }

  const archive = createStoredZip(files);
  if (archive.byteLength > maxBytes) {
    throw new AppError(413, "payload_too_large", "Diary archive is too large to download.");
  }
  return archive;
}
