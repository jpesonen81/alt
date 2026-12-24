import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "../../turso/scripts/lib/db-ops";

vi.mock("@clerk/backend", () => ({
  verifyToken: vi.fn(),
}));
vi.mock("../src/db", () => ({
  checkTursoConnection: vi.fn(),
  withDb: vi.fn(),
}));

import { verifyToken } from "@clerk/backend";
import app from "../src/index";
import { withDb, type AppDatabase } from "../src/db";
import { attachments } from "../src/db/schema";
import { resetTestBlobStore } from "../src/lib/blob";
import { MAX_EXPORT_ARCHIVE_BYTES } from "../src/lib/diaryArchive";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
  TURSO_DATABASE_URL: "libsql://example.turso.io",
  TURSO_AUTH_TOKEN: "token",
};

type ErrorResponse = { error: { code: string; message: string } };
type EntryResponse = { id: string };
type AttachmentResponse = { id: string };

const TINY_WEBP = Uint8Array.from(
  atob("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="),
  (char) => char.charCodeAt(0),
);
const decoder = new TextDecoder();

let client: Client;
let db: AppDatabase;

beforeEach(async () => {
  resetTestBlobStore();
  client = createClient({ url: ":memory:" });
  await migrateDatabase(client);
  db = drizzle({ client });

  vi.mocked(withDb).mockReset();
  vi.mocked(withDb).mockImplementation((async (
    _env: unknown,
    operation: (database: AppDatabase) => Promise<unknown>,
  ) => operation(db)) as never);

  vi.mocked(verifyToken).mockReset();
  vi.mocked(verifyToken).mockImplementation(async (token) => ({
    sub: String(token).replace(/^token_/, ""),
  }) as never);
});

afterEach(() => {
  client.close();
});

function jsonRequest(method: string, path: string, userId = "user_1", body?: unknown) {
  return app.request(
    `http://localhost${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer token_${userId}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    ENV,
  );
}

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
  return files;
}

describe("GET /api/export", () => {
  it("rejects a missing token", async () => {
    const response = await app.request("http://localhost/api/export", { method: "GET" }, ENV);
    expect(response.status).toBe(401);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("unauthorized");
  });

  it("returns an empty sanitized zip for a new diary", async () => {
    const response = await jsonRequest("GET", "/api/export");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="munjuttu-diary-\d{4}-\d{2}-\d{2}\.zip"$/,
    );
    const files = storedFiles(new Uint8Array(await response.arrayBuffer()));
    expect([...files.keys()]).toEqual(["manifest.json", "entries.json"]);
    expect(JSON.parse(decoder.decode(files.get("entries.json")))).toEqual({ entries: [] });
    expect(JSON.parse(decoder.decode(files.get("manifest.json")))).toMatchObject({
      format: "munjuttu-diary",
      version: 1,
      entries: [],
    });
  });

  it("includes owned entries and original WebP bytes", async () => {
    const created = await jsonRequest("POST", "/api/entries", "user_1", {
      title: "Keep this",
      body: "Private body",
    });
    expect(created.status).toBe(201);
    const entry = (await created.json()) as EntryResponse;
    const uploaded = await app.request(
      `http://localhost/api/entries/${entry.id}/attachments`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token_user_1",
          "Content-Type": "image/webp",
        },
        body: TINY_WEBP,
      },
      ENV,
    );
    expect(uploaded.status).toBe(201);
    const attachment = (await uploaded.json()) as AttachmentResponse;

    await jsonRequest("POST", "/api/entries", "user_2", { title: "Other", body: "Not yours" });

    const response = await jsonRequest("GET", "/api/export");
    expect(response.status).toBe(200);
    const files = storedFiles(new Uint8Array(await response.arrayBuffer()));
    const json = decoder.decode(files.get("entries.json"));
    expect(json).toContain("Keep this");
    expect(json).not.toContain("Not yours");
    expect(json).not.toContain("ownerPrincipalId");
    expect(json).not.toContain("clerkUserId");
    expect(json).not.toContain("blobKey");
    expect(files.get(`images/${entry.id}/${attachment.id}.webp`)).toEqual(TINY_WEBP);
  });

  it("rejects unsupported methods", async () => {
    const response = await jsonRequest("POST", "/api/export");
    expect(response.status).toBe(405);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("method_not_allowed");
  });

  it("rejects an oversized diary before reading blobs", async () => {
    const created = await jsonRequest("POST", "/api/entries", "user_1", {
      title: "Huge",
      body: "Too many images",
    });
    expect(created.status).toBe(201);
    const entry = (await created.json()) as EntryResponse;
    await db.insert(attachments).values({
      id: "attachment_huge",
      ownerPrincipalId: "user_1",
      entryId: entry.id,
      blobKey: "missing-on-purpose",
      fileName: "huge.webp",
      mediaType: "image/webp",
      byteSize: MAX_EXPORT_ARCHIVE_BYTES + 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const response = await jsonRequest("GET", "/api/export");
    expect(response.status).toBe(413);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("payload_too_large");
  });
});
