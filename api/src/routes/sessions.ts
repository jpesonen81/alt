import { Hono } from "hono";
import { withDb } from "../db";
import {
  createDisposableRandomSession,
  loginDisposableSession,
  registerDisposableSession,
  revokeSessionByTokenHash,
  INVALID_STREET_LOGIN,
} from "../db/principals";
import { scheduleBurnCleanup } from "../lib/burnCleanup";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { getBearerToken } from "../lib/clerk";
import { assertStreetLoginAllowed, assertStreetMintAllowed, recordStreetLoginFailure, streetClientIp } from "../lib/guestMint";
import { hashToken, isGuestToken } from "../lib/guestToken";
import { parseCappedJsonBody } from "../lib/jsonBody";
import {
  MAX_STREET_LOGIN_JSON_BODY_BYTES,
  MAX_STREET_PASSWORD_LENGTH,
  MIN_STREET_PASSWORD_LENGTH,
} from "../lib/password";
import { isMissingSchemaError } from "../lib/schemaErrors";
import { isValidUsername, normalizeUsername } from "../lib/username";
import type { AuthVariables } from "../middleware/auth";

export const sessionRoutes = new Hono<{ Bindings: EnvBindings; Variables: AuthVariables }>();

const DISPOSABLE_UNAVAILABLE = "Disposable accounts are not available yet.";

function requestIp(c: { req: { header(name: string): string | undefined } }): string {
  return streetClientIp({
    get: (name) => c.req.header(name) ?? null,
  });
}

sessionRoutes.post("/disposable/random", (c) => mintDisposable(c));

async function mintDisposable(c: {
  env: EnvBindings;
  executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void };
  req: { header(name: string): string | undefined };
  json: (body: unknown, status?: 201) => Response;
}): Promise<Response> {
  const env = getEnv(c.env);
  await assertStreetMintAllowed(env, requestIp(c));
  try {
    const created = await withDb(env, (db) => createDisposableRandomSession(db));
    await scheduleBurnCleanup(c, c.env, created.burned);
    return c.json(
      {
        token: created.token,
        sessionId: created.sessionId,
        expiresAt: created.expiresAt,
        username: created.username,
        password: created.password,
        accountExpiresAt: created.accountExpiresAt,
      },
      201,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) {
      throw new AppError(503, "internal_error", DISPOSABLE_UNAVAILABLE);
    }
    throw error;
  }
}

sessionRoutes.post("/disposable/register", (c) => registerDisposable(c));

async function registerDisposable(c: {
  env: EnvBindings;
  executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void };
  req: { header(name: string): string | undefined; raw: Request };
  json: (body: unknown, status?: 201) => Response;
}): Promise<Response> {
  const env = getEnv(c.env);
  const ip = requestIp(c);
  await assertStreetMintAllowed(env, ip);
  const body = await parseCappedJsonBody(c.req.raw, MAX_STREET_LOGIN_JSON_BODY_BYTES);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AppError(400, "bad_request", "Request body must be a JSON object.");
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "username" && key !== "password")) {
    throw new AppError(400, "validation_error", "Unexpected registration field.");
  }
  const username = typeof record.username === "string" ? normalizeUsername(record.username) : "";
  const password = typeof record.password === "string" ? record.password : "";
  if (
    !isValidUsername(username) ||
    password.length < MIN_STREET_PASSWORD_LENGTH ||
    password.length > MAX_STREET_PASSWORD_LENGTH
  ) {
    throw new AppError(
      400,
      "validation_error",
      `Username must be 3-32 characters and password must be ${MIN_STREET_PASSWORD_LENGTH}-${MAX_STREET_PASSWORD_LENGTH} characters.`,
    );
  }

  try {
    const created = await withDb(env, (db) => registerDisposableSession(db, username, password));
    if (!created.ok) {
      if (created.reason === "invalid") {
        throw new AppError(400, "validation_error", "Invalid username or password.");
      }
      throw new AppError(409, "conflict", "Username is already taken.");
    }
    await scheduleBurnCleanup(c, c.env, created.burned);
    return c.json(
      {
        token: created.session.token,
        sessionId: created.session.sessionId,
        expiresAt: created.session.expiresAt,
        accountExpiresAt: created.accountExpiresAt,
        username,
      },
      201,
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isMissingSchemaError(error)) {
      throw new AppError(503, "internal_error", DISPOSABLE_UNAVAILABLE);
    }
    throw error;
  }
}

sessionRoutes.post("/disposable", (c) => loginDisposable(c));

async function loginDisposable(c: {
  env: EnvBindings;
  executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void };
  req: { header(name: string): string | undefined; raw: Request };
  json: (body: unknown, status?: 201) => Response;
}): Promise<Response> {
  const env = getEnv(c.env);
  const ip = requestIp(c);
  await assertStreetLoginAllowed(env, ip);
  const body = await parseCappedJsonBody(c.req.raw, MAX_STREET_LOGIN_JSON_BODY_BYTES);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AppError(400, "bad_request", "Request body must be a JSON object.");
  }
  const record = body as Record<string, unknown>;
  const username = typeof record.username === "string" ? normalizeUsername(record.username) : "";
  const password = typeof record.password === "string" ? record.password : "";
  if (
    !username ||
    !password ||
    !isValidUsername(username) ||
    password.length > MAX_STREET_PASSWORD_LENGTH
  ) {
    if (username && isValidUsername(username)) {
      await recordStreetLoginFailure(env, ip, username);
    }
    throw new AppError(401, "unauthorized", INVALID_STREET_LOGIN);
  }

  try {
    const created = await withDb(env, (db) => loginDisposableSession(db, username, password));
    if (!created.ok) {
      await scheduleBurnCleanup(c, c.env, created.burned);
      await recordStreetLoginFailure(env, ip, username);
      throw new AppError(401, "unauthorized", INVALID_STREET_LOGIN);
    }
    return c.json(
      {
        token: created.session.token,
        sessionId: created.session.sessionId,
        expiresAt: created.session.expiresAt,
        accountExpiresAt: created.accountExpiresAt,
      },
      201,
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isMissingSchemaError(error)) {
      throw new AppError(503, "internal_error", DISPOSABLE_UNAVAILABLE);
    }
    throw error;
  }
}

sessionRoutes.delete("/current", async (c) => {
  if (c.get("authKind") === "linked") {
    return c.body(null, 204);
  }

  const token = getBearerToken(c.req.header("Authorization"));
  if (!token || !isGuestToken(token)) {
    throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
  }

  const tokenHash = await hashToken(token);
  await withDb(getEnv(c.env), (db) => revokeSessionByTokenHash(db, tokenHash));
  return c.body(null, 204);
});

sessionRoutes.all("/disposable/random", (c) => {
  c.header("Allow", "POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for random disposable sessions.`);
});

sessionRoutes.all("/disposable/register", (c) => {
  c.header("Allow", "POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for disposable registration.`);
});

sessionRoutes.all("/disposable", (c) => {
  c.header("Allow", "POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for disposable sessions.`);
});

sessionRoutes.all("/current", (c) => {
  c.header("Allow", "DELETE");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for the current session.`);
});
