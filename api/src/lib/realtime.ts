import { getEnv, hasRedisConfig, type AppEnv, type EnvBindings } from "./env";

export const REALTIME_CHANNEL = "realtime:events";

export type EntryChangeAction = "created" | "updated" | "deleted";
export type PublicPostChangeAction = "published" | "updated" | "unpublished";

export type RealtimeEvent = {
  target_user_id: string;
  event_type: "ENTRY_CHANGED" | "PUBLIC_POST_CHANGED";
  data: Record<string, string>;
};

export function entryChangedEvent(
  clerkUserId: string,
  entryId: string,
  action: EntryChangeAction,
): RealtimeEvent {
  return {
    target_user_id: clerkUserId,
    event_type: "ENTRY_CHANGED",
    data: { entryId, action },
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

  for (const event of events) {
    await publishOne(env, event);
  }
}

async function publishOne(env: AppEnv, event: RealtimeEvent): Promise<void> {
  const baseUrl = env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!baseUrl || !token) return;

  try {
    const response = await fetch(`${baseUrl}/publish/${REALTIME_CHANNEL}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(event),
    });
    if (!response.ok) {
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
