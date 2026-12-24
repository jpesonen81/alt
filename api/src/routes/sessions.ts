import { Hono } from "hono";
import { withDb } from "../db";
import { createGuestSession, revokeSessionByTokenHash } from "../db/principals";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { getBearerToken } from "../lib/clerk";
import { hashToken, isGuestToken } from "../lib/guestToken";
import type { AuthVariables } from "../middleware/auth";

export const sessionRoutes = new Hono<{ Bindings: EnvBindings; Variables: AuthVariables }>();

sessionRoutes.post("/guest", async (c) => {
  const created = await withDb(getEnv(c.env), (db) => createGuestSession(db));
  return c.json(
    {
      token: created.token,
      sessionId: created.sessionId,
      expiresAt: created.expiresAt,
    },
    201,
  );
});

sessionRoutes.delete("/current", async (c) => {
  if (c.get("authKind") !== "guest") {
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

sessionRoutes.all("/guest", (c) => {
  c.header("Allow", "POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for guest sessions.`);
});

sessionRoutes.all("/current", (c) => {
  c.header("Allow", "DELETE");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for the current session.`);
});
