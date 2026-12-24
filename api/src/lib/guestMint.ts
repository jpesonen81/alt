import { AppError } from "./errors";
import { getEnv, hasRedisConfig, type AppEnv, type EnvBindings } from "./env";
import { hashToken } from "./guestToken";
import { logApi } from "./log";
import { traceDependency } from "./trace";

export const GUEST_MINT_LIMIT = 10;
export const STREET_MINT_LIMIT = 10;
export const STREET_LOGIN_IP_LIMIT = 20;
export const STREET_LOGIN_USERNAME_LIMIT = 10;
export const GUEST_MINT_WINDOW_SECONDS = 60 * 60;
const REDIS_TIMEOUT_MS = 5_000;

export function guestClientIp(headers: { get(name: string): string | null }): string {
  const cf = headers.get("CF-Connecting-IP")?.trim();
  if (cf) return cf;
  const forwarded = headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  return forwarded ?? "";
}

export const streetClientIp = guestClientIp;

export async function assertGuestMintAllowed(
  envBindings: EnvBindings,
  clientIp: string,
): Promise<void> {
  return assertStreetMintAllowed(envBindings, clientIp);
}

export async function assertStreetMintAllowed(
  envBindings: EnvBindings,
  clientIp: string,
): Promise<void> {
  await assertLimit(envBindings, `disposable-mint:${await hashToken(clientIp || "unknown")}`, STREET_MINT_LIMIT, {
    unavailable: "Disposable accounts are temporarily unavailable.",
    limited: "Too many disposable accounts. Try again later.",
    span: "redis.disposable_mint",
    log: "disposable_mint_limit_failed",
  });
}

export async function assertStreetLoginAllowed(
  envBindings: EnvBindings,
  clientIp: string,
): Promise<void> {
  const env = getEnv(envBindings);
  if (!hasRedisConfig(env) && env.APP_ENV === "test") return;
  await assertLimit(envBindings, `disposable-login-ip:${await hashToken(clientIp || "unknown")}`, STREET_LOGIN_IP_LIMIT, {
    unavailable: "Disposable login is temporarily unavailable.",
    limited: "Too many sign-in attempts. Try again later.",
    span: "redis.disposable_login",
    log: "disposable_login_limit_failed",
  });
}

function streetLoginFailureKey(clientIp: string, username: string): Promise<string> {
  return hashToken(`${username}\0${clientIp || "unknown"}`).then(
    (digest) => `disposable-login-fail:${digest}`,
  );
}

export async function assertStreetLoginFailureAllowed(
  envBindings: EnvBindings,
  clientIp: string,
  username: string,
): Promise<void> {
  await assertLimit(envBindings, await streetLoginFailureKey(clientIp, username), STREET_LOGIN_USERNAME_LIMIT, {
    unavailable: "Disposable login is temporarily unavailable.",
    limited: "Too many sign-in attempts. Try again later.",
    span: "redis.disposable_login",
    log: "disposable_login_limit_failed",
  });
}

/** Drop the reservation from a successful login so successes do not consume the failure cap. */
export async function releaseStreetLoginFailure(
  envBindings: EnvBindings,
  clientIp: string,
  username: string,
): Promise<void> {
  const env = getEnv(envBindings);
  if (!hasRedisConfig(env)) return;
  await decrementLimit(
    env,
    await streetLoginFailureKey(clientIp, username),
    "redis.disposable_login",
    "disposable_login_limit_failed",
  );
}

async function assertLimit(
  envBindings: EnvBindings,
  key: string,
  limit: number,
  copy: { unavailable: string; limited: string; span: string; log: string },
): Promise<void> {
  const env = getEnv(envBindings);
  if (!hasRedisConfig(env)) {
    if (env.APP_ENV === "test") return;
    throw new AppError(503, "internal_error", copy.unavailable);
  }

  const count = await incrementLimit(env, key, copy.span, copy.log);
  if (count === undefined) {
    throw new AppError(503, "internal_error", copy.unavailable);
  }
  if (count > limit) {
    throw new AppError(429, "rate_limited", copy.limited);
  }
}

async function incrementLimit(
  env: AppEnv,
  key: string,
  span: string,
  log: string,
): Promise<number | undefined> {
  return redisPipeline(
    env,
    [
      ["INCR", key],
      ["EXPIRE", key, String(GUEST_MINT_WINDOW_SECONDS), "NX"],
    ],
    span,
    log,
    (count) => (typeof count === "number" ? count : undefined),
  );
}

async function decrementLimit(
  env: AppEnv,
  key: string,
  span: string,
  log: string,
): Promise<number | undefined> {
  return redisPipeline(env, [["DECR", key]], span, log, (count) =>
    typeof count === "number" ? count : undefined,
  );
}

async function redisPipeline(
  env: AppEnv,
  commands: string[][],
  span: string,
  log: string,
  readCount: (result: unknown) => number | undefined,
): Promise<number | undefined> {
  const baseUrl = env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!baseUrl || !token) return undefined;

  try {
    const response = await traceDependency(span, "http.client", () =>
      fetch(`${baseUrl}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(commands),
        signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
      }),
    );
    if (!response.ok) {
      logApi("warn", log, { status: response.status });
      return undefined;
    }
    const body = (await response.json()) as Array<{ result?: unknown }>;
    return readCount(body[0]?.result);
  } catch (error) {
    logApi("warn", log, {
      errorName: error instanceof Error ? error.name : "Error",
    });
    return undefined;
  }
}
