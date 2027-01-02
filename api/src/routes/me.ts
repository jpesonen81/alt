import { Hono } from "hono";
import { withDb } from "../db";
import {
  claimUsername,
  getPrincipal,
  linkDisposableAccountToClerk,
  toAccountProfile,
} from "../db/principals";
import { scheduleBurnCleanup } from "../lib/burnCleanup";
import { verifyClerkRequestToken } from "../lib/clerk";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { hashToken, isGuestToken } from "../lib/guestToken";
import { isMissingSchemaError } from "../lib/schemaErrors";
import { normalizeUsername } from "../lib/username";
import type { AuthVariables } from "../middleware/auth";

export const meRoutes = new Hono<{ Bindings: EnvBindings; Variables: AuthVariables }>();

meRoutes.get("/", async (c) => {
  const principalId = c.get("principalId");
  try {
    const principal = await withDb(getEnv(c.env), (db) => getPrincipal(db, principalId));
    if (!principal) {
      throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
    }
    return c.json(toAccountProfile(principal));
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isMissingSchemaError(error)) {
      throw new AppError(503, "internal_error", "Diary storage is being upgraded. Try again shortly.");
    }
    throw error;
  }
});

meRoutes.post("/link", async (c) => {
  const env = getEnv(c.env);
  const clerkAuth = await verifyClerkRequestToken(c.req.header("Authorization"), env);
  const disposableToken = c.req.header("X-Disposable-Session");
  if (!disposableToken || !isGuestToken(disposableToken)) {
    throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
  }

  try {
    const tokenHash = await hashToken(disposableToken);
    const linked = await withDb(env, (db) =>
      linkDisposableAccountToClerk(db, tokenHash, clerkAuth.clerkUserId),
    );
    switch (linked.result) {
      case "expired":
        await scheduleBurnCleanup(c, c.env, linked.burned);
        throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
      case "invalid_session":
        throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
      case "identity_in_use":
        throw new AppError(409, "conflict", "This linked account is already connected to another diary.");
      case "not_disposable":
        throw new AppError(409, "conflict", "Only a disposable diary can be linked.");
      case "linked":
      case "already_linked":
        return c.json(toAccountProfile(linked.principal));
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isMissingSchemaError(error)) {
      throw new AppError(503, "internal_error", "Diary storage is being upgraded. Try again shortly.");
    }
    throw error;
  }
});

meRoutes.put("/username", async (c) => {
  const principalId = c.get("principalId");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new AppError(400, "bad_request", "Request body must be valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AppError(400, "bad_request", "Request body must be a JSON object.");
  }
  const username = typeof (body as { username?: unknown }).username === "string"
    ? normalizeUsername((body as { username: string }).username)
    : "";

  try {
    const claimed = await withDb(getEnv(c.env), (db) => claimUsername(db, principalId, username));
    await scheduleBurnCleanup(c, c.env, claimed.burned);
    if (claimed.result === "invalid") {
      throw new AppError(400, "validation_error", "Choose a username of 3–32 letters, numbers, or hyphens.", {
        field: "username",
      });
    }
    if (claimed.result === "taken") {
      throw new AppError(409, "conflict", "That name is taken.");
    }
    if (claimed.result === "already") {
      throw new AppError(409, "conflict", "This account already has a username.");
    }
    const principal = await withDb(getEnv(c.env), (db) => getPrincipal(db, principalId));
    if (!principal) {
      throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
    }
    return c.json(toAccountProfile(principal));
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isMissingSchemaError(error)) {
      throw new AppError(503, "internal_error", "Diary storage is being upgraded. Try again shortly.");
    }
    throw error;
  }
});

meRoutes.all("/", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for the current account.`);
});

meRoutes.all("/username", (c) => {
  c.header("Allow", "PUT");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for username.`);
});

meRoutes.all("/link", (c) => {
  c.header("Allow", "POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for account linking.`);
});
