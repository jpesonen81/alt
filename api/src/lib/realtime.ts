import * as Sentry from "@sentry/cloudflare";
import { getEnv, hasRedisConfig, type AppEnv, type EnvBindings } from "./env";
import { logApi } from "./log";
import { traceDependency } from "./trace";

export const REALTIME_CHANNEL = "realtime:events";

export type EntryChangeAction = "created" | "updated" | "deleted";
export type PublicPostChangeAction = "published" | "updated" | "unpublished";

export type RealtimeEvent = {
  target_user_id: string;
  event_type: "ENTRY_CHANGED" | "PUBLIC_POST_CHANGED";
  data: Record<string, string>;
};

export function entryChangedEvent(
  ownerId: string,
  entryId: string,
  action: EntryChangeAction,
  scope: "owner" | "friend" = "owner",
): RealtimeEvent {
  return {
    target_user_id: ownerId,
    event_type: "ENTRY_CHANGED",
    data: { entryId, action, scope },
  };
}

export function publicPostChangedEvent(
  postId: string,
  action: PublicPostChangeAction,
): RealtimeEvent {
  return {
    target_user_id: "",
    event_type: "PUBLIC_POST_CHANGED",
    data: { id: postId, action },
  };
}

export async function publishRealtimeEvents(
  envBindings: EnvBindings,
  events: RealtimeEvent[],
): Promise<void> {
  const env = getEnv(envBindings);
  if (!hasRedisConfig(env) || events.length === 0) return;

  await Promise.all(events.map((event) => publishOne(env, event)));
}

const REDIS_PUBLISH_TIMEOUT_MS = 5_000;

async function publishOne(env: AppEnv, event: RealtimeEvent): Promise<void> {
  const baseUrl = env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!baseUrl || !token) return;

  try {
    const response = await traceDependency("redis.publish", "http.client", () =>
      fetch(`${baseUrl}/publish/${REALTIME_CHANNEL}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(REDIS_PUBLISH_TIMEOUT_MS),
      }),
    );
    if (!response.ok) {
      logApi("warn", "realtime_publish_failed", {
        status: response.status,
        eventType: event.event_type,
      });
      Sentry.captureMessage("realtime_publish_failed", "warning");
      console.error(
        JSON.stringify({
          level: "error",
          msg: "realtime_publish_failed",
          status: response.status,
          eventType: event.event_type,
        }),
      );
    }
  } catch (error) {
    logApi("warn", "realtime_publish_failed", {
      eventType: event.event_type,
      errorName: error instanceof Error ? error.name : "Error",
    });
    Sentry.captureException(error, { level: "warning" });
    console.error(
      JSON.stringify({
        level: "error",
        msg: "realtime_publish_failed",
        eventType: event.event_type,
        error: error instanceof Error ? error.message : "unknown",
      }),
    );
  }
}

const REDIS_READINESS_TIMEOUT_MS = 5_000;

export async function checkRedisConnection(env: AppEnv, requestId?: string): Promise<boolean> {
  const baseUrl = env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!baseUrl || !token) return false;

  try {
    const response = await traceDependency("redis.ping", "http.client", () =>
      fetch(`${baseUrl}/ping`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REDIS_READINESS_TIMEOUT_MS),
      }),
    );
    if (!response.ok) {
      logApi("warn", "redis_readiness_failed", {
        ...(requestId ? { requestId } : {}),
        status: response.status,
      });
    }
    return response.ok;
  } catch (error) {
    logApi("warn", "redis_readiness_failed", {
      ...(requestId ? { requestId } : {}),
      errorName: error instanceof Error ? error.name : "Error",
    });
    return false;
  }
}
