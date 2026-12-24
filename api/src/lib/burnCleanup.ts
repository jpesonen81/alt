import { createBlobStore } from "./blob";
import { getEnv, type EnvBindings } from "./env";
import { logApi } from "./log";
import { publicPostChangedEvent, publishRealtimeEvents } from "./realtime";
import type { BurnedPrincipal } from "../db/principals";

export type WaitUntilHost = {
  executionCtx?: {
    waitUntil?: (promise: Promise<unknown>) => void;
  };
};

export async function scheduleBurnCleanup(
  host: WaitUntilHost,
  env: EnvBindings,
  burned: BurnedPrincipal | BurnedPrincipal[] | undefined,
): Promise<void> {
  const items = burned === undefined ? [] : Array.isArray(burned) ? burned : [burned];
  const blobKeys = [...new Set(items.flatMap((item) => item.blobKeys))];
  const publicEntryIds = [...new Set(items.flatMap((item) => item.publicEntryIds))];
  if (blobKeys.length === 0 && publicEntryIds.length === 0) return;

  const work = runBurnCleanup(env, { blobKeys, publicEntryIds });
  const waitUntil = readWaitUntil(host);
  if (typeof waitUntil === "function") {
    waitUntil(work);
    return;
  }
  await work;
}

function readWaitUntil(host: WaitUntilHost): ((promise: Promise<unknown>) => void) | undefined {
  try {
    return host.executionCtx?.waitUntil;
  } catch {
    // Hono's executionCtx getter throws outside a Workers runtime (Vitest app.request).
    return undefined;
  }
}

async function runBurnCleanup(
  envBindings: EnvBindings,
  cleanup: { blobKeys: string[]; publicEntryIds: string[] },
): Promise<void> {
  const env = getEnv(envBindings);
  if (cleanup.blobKeys.length > 0) {
    if (env.APP_ENV !== "test" && !env.UPSTASH_BLOB_TOKEN) {
      logApi("warn", "burn_blob_cleanup_skipped", { count: cleanup.blobKeys.length });
    } else {
      try {
        await createBlobStore(env).del(cleanup.blobKeys);
      } catch (error) {
        logApi("warn", "burn_blob_cleanup_failed", {
          count: cleanup.blobKeys.length,
          errorName: error instanceof Error ? error.name : "Error",
        });
      }
    }
  }
  if (cleanup.publicEntryIds.length > 0) {
    await publishRealtimeEvents(
      envBindings,
      cleanup.publicEntryIds.map((id) => publicPostChangedEvent(id, "unpublished")),
    );
  }
}
