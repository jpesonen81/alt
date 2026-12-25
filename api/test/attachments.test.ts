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
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_ENTRY } from "../src/lib/attachmentLimits";
import { resetTestBlobStore } from "../src/lib/blob";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
  TURSO_DATABASE_URL: "libsql://example.turso.io",
  TURSO_AUTH_TOKEN: "token",
};

type EntryResponse = {
  id: string;
  attachments: { id: string; mediaType: string; byteSize: number; createdAt: string }[];
};

type AttachmentResponse = {
  id: string;
  mediaType: string;
  byteSize: number;
  createdAt: string;
};

type ErrorResponse = { error: { code: string; message: string } };

const TINY_WEBP = Uint8Array.from(
  atob("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="),
  (char) => char.charCodeAt(0),
);
const TINY_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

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

function imageRequest(
  method: string,
  path: string,
  options: {
    userId?: string;
    contentType?: string;
    body?: Uint8Array;
    auth?: boolean;
    origin?: string;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (options.auth !== false) {
    headers.Authorization = `Bearer token_${options.userId ?? "user_1"}`;
  }
  if (options.contentType) headers["Content-Type"] = options.contentType;
  if (options.origin) headers.Origin = options.origin;
  return app.request(
    `http://localhost${path}`,
    {
      method,
      headers,
      body: options.body,
    },
    ENV,
  );
}

async function createEntry(visibility: "private" | "public" = "private") {
  const response = await jsonRequest("POST", "/api/entries", "user_1", {
    title: "Photo day",
    body: "A still moment",
    visibility,
  });
  expect(response.status).toBe(201);
  return (await response.json()) as EntryResponse;
}

async function uploadWebp(entryId: string, userId = "user_1") {
  return imageRequest("POST", `/api/entries/${entryId}/attachments`, {
    userId,
    contentType: "image/webp",
    body: TINY_WEBP,
  });
}

describe("image attachments", () => {
  it("accepts a WebP upload and lists it on the owned entry", async () => {
    const entry = await createEntry();
    const uploaded = await uploadWebp(entry.id);
    expect(uploaded.status).toBe(201);
    const attachment = (await uploaded.json()) as AttachmentResponse;
    expect(attachment).toMatchObject({
      mediaType: "image/webp",
      byteSize: TINY_WEBP.byteLength,
    });
    expect(attachment).not.toHaveProperty("blobKey");

    const owned = await jsonRequest("GET", `/api/entries/${entry.id}`);
    expect(owned.status).toBe(200);
    const body = (await owned.json()) as EntryResponse;
    expect(body.attachments).toEqual([
      expect.objectContaining({ id: attachment.id, mediaType: "image/webp" }),
    ]);
    expect(JSON.stringify(body)).not.toContain("blobKey");

    const image = await imageRequest("GET", `/api/entries/${entry.id}/attachments/${attachment.id}`, {
      origin: "http://localhost:5173",
    });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");
    expect(image.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(TINY_WEBP);
  });

  it("rejects JPEG uploads and non-WebP content types", async () => {
    const entry = await createEntry();

    const jpegType = await imageRequest("POST", `/api/entries/${entry.id}/attachments`, {
      contentType: "image/jpeg",
      body: TINY_JPEG,
    });
    expect(jpegType.status).toBe(400);
    expect(((await jpegType.json()) as ErrorResponse).error.code).toBe("validation_error");

    const jpegBytes = await imageRequest("POST", `/api/entries/${entry.id}/attachments`, {
      contentType: "image/webp",
      body: TINY_JPEG,
    });
    expect(jpegBytes.status).toBe(400);
    expect(((await jpegBytes.json()) as ErrorResponse).error.code).toBe("validation_error");

    const headerOnly = await imageRequest("POST", `/api/entries/${entry.id}/attachments`, {
      contentType: "image/webp",
      body: Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0]),
    });
    expect(headerOnly.status).toBe(400);
    expect(((await headerOnly.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("rejects oversized image bodies", async () => {
    const entry = await createEntry();
    const oversized = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    oversized.set(TINY_WEBP);
    const response = await imageRequest("POST", `/api/entries/${entry.id}/attachments`, {
      contentType: "image/webp",
      body: oversized,
    });
    expect(response.status).toBe(413);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("payload_too_large");
  });

  it("rejects a seventh image on the same entry", async () => {
    const entry = await createEntry();
    for (let index = 0; index < MAX_ATTACHMENTS_PER_ENTRY; index += 1) {
      const uploaded = await uploadWebp(entry.id);
      expect(uploaded.status).toBe(201);
    }
    const seventh = await uploadWebp(entry.id);
    expect(seventh.status).toBe(400);
    expect(((await seventh.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("keeps owner image access inside ownership boundaries", async () => {
    const entry = await createEntry();
    const uploaded = await uploadWebp(entry.id);
    const attachment = (await uploaded.json()) as AttachmentResponse;

    const forbidden = await imageRequest(
      "GET",
      `/api/entries/${entry.id}/attachments/${attachment.id}`,
      { userId: "user_2" },
    );
    expect(forbidden.status).toBe(403);

    const missing = await imageRequest(
      "GET",
      `/api/entries/${entry.id}/attachments/missing`,
    );
    expect(missing.status).toBe(404);

    const unauthenticated = await imageRequest(
      "GET",
      `/api/entries/${entry.id}/attachments/${attachment.id}`,
      { auth: false },
    );
    expect(unauthenticated.status).toBe(401);
  });

  it("serves public images only while the parent entry is public", async () => {
    const privateEntry = await createEntry("private");
    const privateUpload = await uploadWebp(privateEntry.id);
    const privateAttachment = (await privateUpload.json()) as AttachmentResponse;

    const hidden = await imageRequest(
      "GET",
      `/api/posts/${privateEntry.id}/attachments/${privateAttachment.id}`,
      { auth: false },
    );
    expect(hidden.status).toBe(404);

    const publicEntry = await createEntry("public");
    const publicUpload = await uploadWebp(publicEntry.id);
    const publicAttachment = (await publicUpload.json()) as AttachmentResponse;

    const publicPost = await app.request(`http://localhost/api/posts/${publicEntry.id}`, {}, ENV);
    expect(publicPost.status).toBe(200);
    expect(await publicPost.json()).toMatchObject({
      id: publicEntry.id,
      attachments: [{ id: publicAttachment.id }],
    });

    const visible = await imageRequest(
      "GET",
      `/api/posts/${publicEntry.id}/attachments/${publicAttachment.id}`,
      { auth: false, origin: "http://localhost:5173" },
    );
    expect(visible.status).toBe(200);
    expect(visible.headers.get("content-type")).toBe("image/webp");
    expect(visible.headers.get("cache-control")).toBe("no-store");
    expect(visible.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
    expect(new Uint8Array(await visible.arrayBuffer())).toEqual(TINY_WEBP);
  });

  it("deletes image metadata with the entry", async () => {
    const entry = await createEntry();
    const uploaded = await uploadWebp(entry.id);
    const attachment = (await uploaded.json()) as AttachmentResponse;

    const deleted = await jsonRequest("DELETE", `/api/entries/${entry.id}`);
    expect(deleted.status).toBe(204);
    await expect(db.select().from(attachments)).resolves.toEqual([]);

    const missing = await imageRequest(
      "GET",
      `/api/entries/${entry.id}/attachments/${attachment.id}`,
    );
    expect(missing.status).toBe(404);
  });

  it("deletes a single owned image", async () => {
    const entry = await createEntry();
    const uploaded = await uploadWebp(entry.id);
    const attachment = (await uploaded.json()) as AttachmentResponse;

    const deleted = await imageRequest(
      "DELETE",
      `/api/entries/${entry.id}/attachments/${attachment.id}`,
    );
    expect(deleted.status).toBe(204);

    const owned = await jsonRequest("GET", `/api/entries/${entry.id}`);
    expect(((await owned.json()) as EntryResponse).attachments).toEqual([]);
  });
});
