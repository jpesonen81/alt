import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "../src/lib/api";
import type { Entry } from "../src/lib/api";
import { createDiaryArchive, createZip } from "../src/lib/export";
import { createMockApiClient } from "../src/lib/mockApi";

const decoder = new TextDecoder();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

async function archiveFiles(blob: Blob): Promise<Map<string, Uint8Array>> {
  return storedFiles(new Uint8Array(await blob.arrayBuffer()));
}

function entryWithImage(): Entry {
  return {
    id: "entry-1",
    title: "A private note",
    body: "Keep this text",
    mood: "calm",
    visibility: "private",
    published_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    attachments: [{
      id: "image-1",
      media_type: "image/webp",
      byte_size: 4,
      created_at: "2026-01-01T00:00:00.000Z",
    }],
  };
}

describe("diary export", () => {
  it("creates a ZIP with sanitized JSON and the original WebP bytes", async () => {
    const image = Uint8Array.from([82, 73, 70, 70]);
    const entry = Object.assign(entryWithImage(), {
      ownerPrincipalId: "owner-secret",
      password: "password-secret",
    });
    const archive = await createDiaryArchive(
      [entry],
      new Map([["image-1", new Blob([image], { type: "image/webp" })]]),
    );
    expect(archive.type).toBe("application/zip");
    const files = await archiveFiles(archive);
    expect([...files.keys()]).toEqual([
      "manifest.json",
      "entries.json",
      "images/entry-1/image-1.webp",
    ]);
    expect(files.get("images/entry-1/image-1.webp")).toEqual(image);
    const manifest = JSON.parse(decoder.decode(files.get("manifest.json"))) as {
      format: string;
      version: number;
    };
    expect(manifest).toMatchObject({ format: "munjuttu-diary", version: 1 });
    const exported = decoder.decode(files.get("entries.json"));
    expect(exported).toContain("A private note");
    expect(exported).not.toContain("ownerPrincipalId");
    expect(exported).not.toContain("owner-secret");
    expect(exported).not.toContain("password-secret");
    expect(exported).not.toContain("token");
  });

  it("writes the ZIP CRC and sizes for stored files", async () => {
    const archive = await createZip([{ name: "a.txt", data: "hello" }]);
    const bytes = new Uint8Array(await archive.arrayBuffer());
    expect(read32(bytes, 14)).toBe(0x3610a686);
    expect(read32(bytes, 18)).toBe(5);
    expect(read32(bytes, 22)).toBe(5);
  });

  it("refuses to silently omit a missing image", async () => {
    await expect(createDiaryArchive([entryWithImage()], new Map())).rejects.toThrow(
      "Missing image data for attachment image-1.",
    );
  });

  it("exports mock entries and uploaded images", async () => {
    const client = createMockApiClient({ latencyMs: 0, seed: false });
    const entry = await client.createEntry({ title: "Mock note", body: "Archive me" });
    const image = Uint8Array.from([82, 73, 70, 70]);
    const attachment = await client.uploadAttachment(entry.id, new Blob([image], { type: "image/webp" }));
    const files = await archiveFiles(await client.exportDiary());
    expect(decoder.decode(files.get("entries.json"))).toContain("Mock note");
    expect(files.get(`images/${entry.id}/${attachment.id}.webp`)).toEqual(image);
  });

  it("requests the authenticated archive endpoint with a ZIP accept header and timeout", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn(async () => new Response(new Blob(["zip"], { type: "application/zip" })));
    vi.stubGlobal("fetch", fetchMock);
    const getToken = vi.fn(async () => "session-token");
    const client = createApiClient({ baseUrl: "https://api.example", getToken });
    const archive = await client.exportDiary();
    expect(archive).toBeInstanceOf(Blob);
    expect(getToken).toHaveBeenCalledOnce();
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example/api/export",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Accept: "application/zip",
          Authorization: "Bearer session-token",
        }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("rejects a successful non-ZIP response instead of downloading it", async () => {
    const fetchMock = vi.fn(async () => new Response("<html>not an archive</html>", {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createApiClient({
      baseUrl: "https://api.example",
      getToken: async () => "session-token",
    });

    await expect(client.exportDiary()).rejects.toMatchObject({
      status: 200,
      code: "internal_error",
    });
  });
});
