import { AppError } from "./errors";
import { getEnv, hasRedisConfig, type AppEnv, type EnvBindings } from "./env";
import { hashToken } from "./guestToken";
import { logApi } from "./log";
import { traceDependency } from "./trace";

export const GUEST_MINT_LIMIT = 10;
export const GUEST_MINT_WINDOW_SECONDS = 60 * 60;
const REDIS_TIMEOUT_MS = 5_000;

export function guestClientIp(headers: { get(name: string): string | null }): string {
  const cf = headers.get("CF-Connecting-IP")?.trim();
  if (cf) return cf;
  const forwarded = headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  return forwarded ?? "";
}

export async function assertGuestMintAllowed(
  envBindings: EnvBindings,
  clientIp: string,
): Promise<void> {
  const env = getEnv(envBindings);
  if (!hasRedisConfig(env)) {
    if (env.APP_ENV === "test") return;
    throw new AppError(503, "internal_error", "Guest sessions are temporarily unavailable.");
  }

  const count = await incrementGuestMint(env, clientIp);
  if (count === undefined) {
    throw new AppError(503, "internal_error", "Guest sessions are temporarily unavailable.");
  }
  if (count > GUEST_MINT_LIMIT) {
    throw new AppError(429, "rate_limited", "Too many guest sessions. Try again later.");
  }
}

async function incrementGuestMint(env: AppEnv, clientIp: string): Promise<number | undefined> {
  const baseUrl = env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!baseUrl || !token) return undefined;

  const key = `guest-mint:${await hashToken(clientIp || "unknown")}`;
  try {
    const response = await traceDependency("redis.guest_mint", "http.client", () =>
      fetch(`${baseUrl}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          ["INCR", key],
          ["EXPIRE", key, String(GUEST_MINT_WINDOW_SECONDS), "NX"],
        ]),
        signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
      }),
    );
    if (!response.ok) {
      logApi("warn", "guest_mint_limit_failed", { status: response.status });
      return undefined;
    }
    const body = (await response.json()) as Array<{ result?: unknown }>;
    const count = body[0]?.result;
    return typeof count === "number" ? count : undefined;
  } catch (error) {
    logApi("warn", "guest_mint_limit_failed", {
      errorName: error instanceof Error ? error.name : "Error",
    });
    return undefined;
  }
}
