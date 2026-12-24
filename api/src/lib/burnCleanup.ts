import { createBlobStore } from "./blob";
import { getEnv, type EnvBindings } from "./env";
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
  if (cleanup.blobKeys.length > 0 && (env.APP_ENV === "test" || env.UPSTASH_BLOB_TOKEN)) {
    try {
      await createBlobStore(env).del(cleanup.blobKeys);
    } catch {
      // Best-effort: the Turso row is already gone.
    }
  }
  if (cleanup.publicEntryIds.length > 0) {
    await publishRealtimeEvents(
      envBindings,
      cleanup.publicEntryIds.map((id) => publicPostChangedEvent(id, "unpublished")),
    );
  }
}
