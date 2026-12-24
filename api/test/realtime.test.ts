import { afterEach, describe, expect, it, vi } from "vitest";
import { publishRealtimeEvents } from "../src/lib/realtime";

describe("publishRealtimeEvents", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("skips publish when Redis is not configured", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await publishRealtimeEvents(
      { APP_ENV: "test", ALLOWED_ORIGINS: "http://localhost:5173" },
      [
        {
          target_user_id: "user_1",
          event_type: "ENTRY_CHANGED",
          data: { entryId: "entry_1", action: "created" },
        },
      ],
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("publishes JSON events through the Upstash REST API", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ result: 1 }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await publishRealtimeEvents(
      {
        APP_ENV: "test",
        ALLOWED_ORIGINS: "http://localhost:5173",
        UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io/",
        UPSTASH_REDIS_REST_TOKEN: "redis-token",
      },
      [
        {
          target_user_id: "user_1",
          event_type: "ENTRY_CHANGED",
          data: { entryId: "entry_1", action: "created" },
        },
      ],
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://redis.example.upstash.io/publish/realtime:events",
    );
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: {
        Authorization: "Bearer redis-token",
        "Content-Type": "application/json",
      },
    });
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
