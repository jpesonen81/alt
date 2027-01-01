import { AppError } from "./errors";
import { getEnv, hasRedisConfig, type AppEnv, type EnvBindings } from "./env";
import { hashToken } from "./guestToken";
import { logApi } from "./log";
import { traceDependency } from "./trace";

export const ENTRY_IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

const REDIS_TIMEOUT_MS = 5_000;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type EntryIdempotencyReservation =
  | { status: "acquired"; entryId: string }
  | { status: "existing"; entryId: string };

function storageUnavailable(): AppError {
  return new AppError(503, "internal_error", "Idempotency storage is temporarily unavailable.");
}

export function parseEntryIdempotencyKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new AppError(
      400,
      "validation_error",
      "Idempotency-Key must be 1-128 letters, digits, dots, underscores, or hyphens.",
      { field: "idempotencyKey" },
    );
  }
  return key;
}

async function storageKey(principalId: string, key: string): Promise<string> {
  return `entry-create-idempotency:${await hashToken(`${principalId}\0${key}`)}`;
}

async function redisPipeline(env: AppEnv, commands: string[][]): Promise<unknown[] | undefined> {
  const baseUrl = env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!baseUrl || !token) return undefined;

  try {
    const response = await traceDependency("redis.entry_idempotency", "http.client", () =>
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
      logApi("warn", "entry_idempotency_failed", { status: response.status });
      return undefined;
    }
    const body = (await response.json()) as Array<{ result?: unknown }>;
    if (!Array.isArray(body)) return undefined;
    return body.map((item) => item?.result);
  } catch (error) {
    logApi("warn", "entry_idempotency_failed", {
      errorName: error instanceof Error ? error.name : "Error",
    });
    return undefined;
  }
}

/**
 * Reserve a create before writing to Turso. Only the generated entry id is
 * stored; the principal and client key are hashed into the Redis key.
 */
export async function reserveEntryIdempotency(
  envBindings: EnvBindings,
  principalId: string,
  key: string,
  entryId: string,
): Promise<EntryIdempotencyReservation> {
  const env = getEnv(envBindings);
  if (!hasRedisConfig(env)) throw storageUnavailable();
  const redisKey = await storageKey(principalId, key);
  const reserved = await redisPipeline(env, [
    ["SET", redisKey, entryId, "NX", "EX", String(ENTRY_IDEMPOTENCY_TTL_SECONDS)],
  ]);
  if (!reserved || reserved.length !== 1) throw storageUnavailable();
  if (reserved[0] === "OK") return { status: "acquired", entryId };
  if (reserved[0] !== null) throw storageUnavailable();

  const existing = await redisPipeline(env, [["GET", redisKey]]);
  const existingEntryId = existing?.[0];
  if (typeof existingEntryId !== "string" || existingEntryId.length === 0) {
    throw storageUnavailable();
  }
  return { status: "existing", entryId: existingEntryId };
}

/** Best-effort cleanup after a failed create; never mask the database error. */
export async function releaseEntryIdempotency(
  envBindings: EnvBindings,
  principalId: string,
  key: string,
): Promise<void> {
  const env = getEnv(envBindings);
  if (!hasRedisConfig(env)) return;
  await redisPipeline(env, [["DEL", await storageKey(principalId, key)]]);
}
