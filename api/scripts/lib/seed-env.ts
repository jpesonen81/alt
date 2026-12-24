import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type SeedTarget = "local" | "testing";

export type SeedCliOptions = {
  target: SeedTarget;
  confirm: boolean;
  reset: boolean;
  dryRun: boolean;
  apiUrl?: string;
  count?: number;
};

export type SeedSecrets = {
  clerkSecretKey: string;
  tursoDatabaseUrl: string;
  tursoAuthToken: string;
  blobToken: string;
  seedUserPassword: string;
};

export type SentryLogsCredential = {
  token: string;
  source: "SENTRY_LOGS_TOKEN";
};

const LOCAL_API_URL = "http://localhost:5173";
export const TESTING_API_URL = "https://munjuttu-api.munjuttu.workers.dev";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function parseSeedArgs(argv: string[]): SeedCliOptions {
  const getArg = (name: string): string | undefined => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };

  const targetRaw = getArg("--target") ?? "local";
  if (targetRaw !== "local" && targetRaw !== "testing") {
    throw new Error('--target must be "local" or "testing".');
  }

  const countRaw = getArg("--count");
  const count = countRaw === undefined ? undefined : Number(countRaw);
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) {
    throw new Error("--count must be a positive integer.");
  }

  return {
    target: targetRaw,
    confirm: argv.includes("--confirm"),
    reset: argv.includes("--reset"),
    dryRun: argv.includes("--dry-run"),
    apiUrl: getArg("--api-url") ?? getArg("--url"),
    count,
  };
}

export function assertSeedWriteAllowed(options: SeedCliOptions): void {
  if (options.dryRun) return;
  if (!options.confirm) {
    throw new Error(
      "Refusing to write the shared development Turso/Blob stack without --confirm.",
    );
  }
}

export function assertLivePostAllowed(options: SeedCliOptions, baseUrl: string): void {
  if (baseUrl === TESTING_API_URL && !options.confirm) {
    throw new Error("Refusing to post to the testing Worker without --confirm.");
  }
}

export function apiBaseUrl(target: SeedTarget, override?: string): string {
  if (!override?.trim()) {
    return target === "testing" ? TESTING_API_URL : LOCAL_API_URL;
  }

  const origin = normalizeApiOrigin(override);
  if (target === "local") {
    if (!isLoopbackOrigin(origin)) {
      throw new Error(
        "Local --api-url must be a loopback origin. Use --target testing --confirm for the testing Worker.",
      );
    }
    return origin;
  }
  if (origin !== TESTING_API_URL) {
    throw new Error(`Testing --api-url must be ${TESTING_API_URL}.`);
  }
  return TESTING_API_URL;
}

function normalizeApiOrigin(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid API URL: ${raw}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("API URL must not include credentials.");
  }
  if (parsed.search || parsed.hash || (parsed.pathname !== "/" && parsed.pathname !== "")) {
    throw new Error("API URL must be an origin without a path, query, or hash.");
  }
  return parsed.origin;
}

function isLoopbackOrigin(origin: string): boolean {
  const parsed = new URL(origin);
  return (
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    LOOPBACK_HOSTS.has(parsed.hostname)
  );
}

export function parseDevVars(content: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key) vars[key] = value;
  }
  return vars;
}

async function loadDevVarMap(
  env: NodeJS.ProcessEnv = process.env,
  readFileImpl: typeof readFile = readFile,
): Promise<(key: string) => string> {
  let fileVars: Record<string, string> = {};
  try {
    fileVars = parseDevVars(
      await readFileImpl(join(dirname(fileURLToPath(import.meta.url)), "../../../.dev.vars"), "utf8"),
    );
  } catch {
    // Environment variables can supply the same keys.
  }
  return (key: string): string => env[key]?.trim() || fileVars[key]?.trim() || "";
}

export function sentryEnvironmentForTarget(target: SeedTarget): string {
  return target === "testing" ? "testing" : "development";
}

export async function loadSentryLogsCredential(
  env: NodeJS.ProcessEnv = process.env,
  readFileImpl: typeof readFile = readFile,
): Promise<SentryLogsCredential> {
  const read = await loadDevVarMap(env, readFileImpl);
  const logsToken = read("SENTRY_LOGS_TOKEN");
  if (logsToken) return { token: logsToken, source: "SENTRY_LOGS_TOKEN" };
  throw new Error(
    "Missing SENTRY_LOGS_TOKEN. Sentry log queries need a token with org:read.",
  );
}

export async function loadSeedSecrets(
  env: NodeJS.ProcessEnv = process.env,
  readFileImpl: typeof readFile = readFile,
): Promise<SeedSecrets> {
  const read = await loadDevVarMap(env, readFileImpl);
  const secrets: SeedSecrets = {
    clerkSecretKey: read("CLERK_SECRET_KEY"),
    tursoDatabaseUrl: read("TURSO_DATABASE_URL"),
    tursoAuthToken: read("TURSO_AUTH_TOKEN"),
    blobToken: read("UPSTASH_BLOB_TOKEN"),
    seedUserPassword: read("SEED_USER_PASSWORD"),
  };

  const missing = Object.entries({
    CLERK_SECRET_KEY: secrets.clerkSecretKey,
    TURSO_DATABASE_URL: secrets.tursoDatabaseUrl,
    TURSO_AUTH_TOKEN: secrets.tursoAuthToken,
    UPSTASH_BLOB_TOKEN: secrets.blobToken,
    SEED_USER_PASSWORD: secrets.seedUserPassword,
  })
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length > 0) {
    throw new Error(`Missing seed secrets: ${missing.join(", ")}.`);
  }
  if (secrets.seedUserPassword.length < 8) {
    throw new Error("SEED_USER_PASSWORD must be at least 8 characters.");
  }
  assertDevelopmentClerkKey(secrets.clerkSecretKey);
  return secrets;
}

export function assertDevelopmentClerkKey(secretKey: string): void {
  if (secretKey.startsWith("sk_live_")) {
    throw new Error("Refusing to seed a Clerk production instance.");
  }
  if (!secretKey.startsWith("sk_test_")) {
    throw new Error("CLERK_SECRET_KEY must be a Clerk development secret (sk_test_...).");
  }
}

export function normalizeTursoUrl(url: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `libsql://${url}`;
}
