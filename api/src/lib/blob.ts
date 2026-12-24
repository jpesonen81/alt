import * as Sentry from "@sentry/cloudflare";
import { Bucket, BlobError } from "@upstash/blob";
import { MAX_ATTACHMENT_BYTES, WEBP_MEDIA_TYPE } from "./attachmentLimits";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { logApi } from "./log";
import { traceDependency } from "./trace";

export type StoredBlob = {
  body: ReadableStream<Uint8Array>;
  contentType: string;
};

export type BlobStore = {
  put(path: string, body: Uint8Array, contentType: string): Promise<void>;
  get(path: string): Promise<StoredBlob | null>;
  del(paths: string[]): Promise<void>;
};

const testObjects = new Map<string, { bytes: Uint8Array; contentType: string }>();

export function resetTestBlobStore(): void {
  testObjects.clear();
}

export function blobObjectKey(ownerPrincipalId: string, entryId: string, attachmentId: string): string {
  return `${ownerPrincipalId}/${entryId}/${attachmentId}.webp`;
}

export function hasBlobConfig(env: AppEnv): boolean {
  return Boolean(env.UPSTASH_BLOB_TOKEN);
}

export function createBlobStore(env: AppEnv): BlobStore {
  if (env.APP_ENV === "test") {
    return memoryBlobStore();
  }
  if (!env.UPSTASH_BLOB_TOKEN) {
    throw new AppError(503, "internal_error", "Image storage is not configured.");
  }
  return upstashBlobStore(env.UPSTASH_BLOB_TOKEN);
}

function memoryBlobStore(): BlobStore {
  return {
    async put(path, body, contentType) {
      testObjects.set(path, { bytes: body, contentType });
    },
    async get(path) {
      const stored = testObjects.get(path);
      if (!stored) return null;
      return {
        body: new Blob([stored.bytes]).stream(),
        contentType: stored.contentType,
      };
    },
    async del(paths) {
      for (const path of paths) testObjects.delete(path);
    },
  };
}

const BLOB_READINESS_TIMEOUT_MS = 5_000;

export async function checkBlobConnection(env: AppEnv, requestId?: string): Promise<boolean> {
  if (!env.UPSTASH_BLOB_TOKEN) return false;
  if (env.APP_ENV === "test") return true;

  try {
    const bucket = new Bucket({ token: env.UPSTASH_BLOB_TOKEN });
    await Promise.race([
      traceDependency("blob.list", "file", () => bucket.list({ limit: 1 })),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("blob_readiness_timeout")), BLOB_READINESS_TIMEOUT_MS);
      }),
    ]);
    return true;
  } catch (error) {
    logApi("warn", "blob_readiness_failed", {
      ...(requestId ? { requestId } : {}),
      errorName: error instanceof Error ? error.name : "Error",
    });
    Sentry.captureException(error, { level: "warning" });
    return false;
  }
}

function upstashBlobStore(token: string): BlobStore {
  const bucket = new Bucket({ token });
  return {
    async put(path, body, contentType) {
      await traceDependency("blob.put", "file", () =>
        bucket.put(path, body, {
          contentType,
          contentTypes: [WEBP_MEDIA_TYPE],
          maxSize: MAX_ATTACHMENT_BYTES,
        }),
      );
    },
    async get(path) {
      try {
        const downloaded = await traceDependency("blob.get", "file", () => bucket.get(path));
        return {
          body: downloaded.body,
          contentType: downloaded.contentType || WEBP_MEDIA_TYPE,
        };
      } catch (error) {
        if (error instanceof BlobError && error.code === "not_found") return null;
        throw error;
      }
    },
    async del(paths) {
      if (paths.length === 0) return;
      await traceDependency("blob.delete", "file", () =>
        bucket.del(paths.length === 1 ? paths[0]! : paths),
      );
    },
  };
}
