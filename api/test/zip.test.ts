import { describe, expect, it } from "vitest";
import { crc32, createStoredZip, storedZipByteLength } from "../src/lib/zip";
import { AppError } from "../src/lib/errors";
import { buildDiaryArchive, projectExportEntry } from "../src/lib/diaryArchive";
import type { Attachment, Entry } from "../src/db/schema";

const decoder = new TextDecoder();

function read32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
}

function read16(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 2).getUint16(0, true);
}

function storedFiles(bytes: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset < bytes.byteLength && read32(bytes, offset) === 0x04034b50) {
    const size = read32(bytes, offset + 18);
    const nameLength = read16(bytes, offset + 26);
    const extraLength = read16(bytes, offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = decoder.decode(bytes.slice(nameStart, nameStart + nameLength));
    files.set(name, bytes.slice(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  expect(read32(bytes, offset)).toBe(0x02014b50);
  expect(read32(bytes, bytes.byteLength - 22)).toBe(0x06054b50);
  return files;
}

describe("stored zip", () => {
  it("writes CRC and sizes for stored files", () => {
    const bytes = createStoredZip([{ name: "a.txt", data: "hello" }]);
    expect(read32(bytes, 14)).toBe(0x3610a686);
    expect(read32(bytes, 18)).toBe(5);
    expect(read32(bytes, 22)).toBe(5);
    expect(crc32(new TextEncoder().encode("hello"))).toBe(0x3610a686);
  });

  it("counts UTF-8 names, payloads, and ZIP records", () => {
    const data = "é".repeat(10);
    const bytes = createStoredZip([{ name: "é.json", data }]);
    expect(
      storedZipByteLength([
        { name: "é.json", byteLength: new TextEncoder().encode(data).byteLength },
      ]),
    ).toBe(bytes.byteLength);
    expect(bytes.byteLength).toBeGreaterThan(data.length + "é.json".length);
  });
});

describe("diary archive projection", () => {
  it("omits owner ids, blob keys, and clerk fields", () => {
    const entry = {
      id: "entry-1",
      ownerPrincipalId: "owner-secret",
      title: "A private note",
      body: "Keep this text",
      mood: "calm",
      visibility: "private",
      publishedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      idempotencyKeyHash: "key-hash-secret",
      idempotencyRequestHash: "request-hash-secret",
    } as Entry;
    const attachment = {
      id: "image-1",
      ownerPrincipalId: "owner-secret",
      entryId: "entry-1",
      blobKey: "owner-secret/entry-1/image-1.webp",
      fileName: "photo.webp",
      mediaType: "image/webp",
      byteSize: 4,
      createdAt: "2026-01-01T00:00:00.000Z",
    } as Attachment;
    const projected = projectExportEntry(entry, [attachment]);
    const archive = buildDiaryArchive(
      [projected],
      new Map([["image-1", Uint8Array.from([82, 73, 70, 70])]]),
    );
    const files = storedFiles(archive);
    const json = decoder.decode(files.get("entries.json"));
    expect(json).toContain("A private note");
    expect(json).not.toContain("ownerPrincipalId");
    expect(json).not.toContain("owner-secret");
    expect(json).not.toContain("blobKey");
    expect(json).not.toContain("clerkUserId");
    expect(json).not.toContain("idempotency");
    expect(json).not.toContain("key-hash-secret");
    expect(json).not.toContain("request-hash-secret");
    expect(json).not.toContain("token");
    expect(JSON.parse(decoder.decode(files.get("manifest.json")))).toMatchObject({
      format: "munjuttu-diary",
      version: 1,
    });
    expect(files.get("images/entry-1/image-1.webp")).toEqual(Uint8Array.from([82, 73, 70, 70]));
  });

  it("rejects archives whose ZIP would exceed the cap", () => {
    const projected = projectExportEntry(
      {
        id: "entry-1",
        ownerPrincipalId: "owner-secret",
        title: "A private note",
        body: "Keep this text",
        mood: "calm",
        visibility: "private",
        publishedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      } as Entry,
      [
        {
          id: "image-1",
          ownerPrincipalId: "owner-secret",
          entryId: "entry-1",
          blobKey: "owner-secret/entry-1/image-1.webp",
          fileName: "photo.webp",
          mediaType: "image/webp",
          byteSize: 4,
          createdAt: "2026-01-01T00:00:00.000Z",
        } as Attachment,
      ],
    );
    try {
      buildDiaryArchive([projected], new Map([["image-1", Uint8Array.from([82, 73, 70, 70])]]), 40);
      throw new Error("expected payload_too_large");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).status).toBe(413);
      expect((error as AppError).code).toBe("payload_too_large");
    }
  });
});
