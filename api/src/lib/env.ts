export type AppEnv = {
  APP_ENV: string;
  ALLOWED_ORIGINS: string;
  CLERK_SECRET_KEY?: string;
  TURSO_DATABASE_URL?: string;
  TURSO_AUTH_TOKEN?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  UPSTASH_BLOB_TOKEN?: string;
  SENTRY_DSN?: string;
};

export type EnvBindings = Partial<AppEnv>;

const TRUE = new Set(["1", "true", "yes", "on"]);

export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function isOriginAllowed(origin: string, allowlist: string[]): boolean {
  if (allowlist.includes("*")) return true;
  return allowlist.includes(origin);
}

export function getEnv(cEnv: EnvBindings): AppEnv {
  return {
    APP_ENV: cEnv.APP_ENV ?? "development",
    ALLOWED_ORIGINS:
      cEnv.ALLOWED_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173",
    CLERK_SECRET_KEY: emptyToUndefined(cEnv.CLERK_SECRET_KEY),
    TURSO_DATABASE_URL: emptyToUndefined(cEnv.TURSO_DATABASE_URL),
    TURSO_AUTH_TOKEN: emptyToUndefined(cEnv.TURSO_AUTH_TOKEN),
    UPSTASH_REDIS_REST_URL: emptyToUndefined(cEnv.UPSTASH_REDIS_REST_URL),
    UPSTASH_REDIS_REST_TOKEN: emptyToUndefined(cEnv.UPSTASH_REDIS_REST_TOKEN),
    UPSTASH_BLOB_TOKEN: emptyToUndefined(cEnv.UPSTASH_BLOB_TOKEN),
    SENTRY_DSN: emptyToUndefined(cEnv.SENTRY_DSN),
  };
}

export function hasTursoConfig(env: AppEnv): boolean {
  return Boolean(env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN);
}

export function hasRedisConfig(env: AppEnv): boolean {
  return Boolean(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
}

export function isDevelopment(env: AppEnv): boolean {
  return env.APP_ENV === "development" || env.APP_ENV === "test";
}

export function boolFromEnv(value: string | undefined): boolean {
  return TRUE.has((value ?? "").toLowerCase());
}

function emptyToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed === "" ? undefined : trimmed;
}
