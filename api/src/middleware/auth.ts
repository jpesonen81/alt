import type { MiddlewareHandler } from "hono";
import { withDb } from "../db";
import {
  ensureClerkPrincipal,
  getActiveSessionByTokenHash,
} from "../db/principals";
import { getBearerToken, verifyClerkRequestToken } from "../lib/clerk";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { hashToken, isGuestToken } from "../lib/guestToken";
import type { AppVariables } from "./requestContext";

export type AuthKind = "clerk" | "guest";

export type AuthVariables = AppVariables & {
  principalId: string;
  authKind: AuthKind;
  clerkUserId?: string;
  clerkSessionId?: string;
};

export const requireAuth = (): MiddlewareHandler<{
  Bindings: EnvBindings;
  Variables: AuthVariables;
}> => {
  return async (c, next) => {
    const env = getEnv(c.env);
    const token = getBearerToken(c.req.header("Authorization"));
    if (!token) {
      throw new AppError(401, "unauthorized", "Missing or invalid Authorization bearer token.");
    }

    if (isGuestToken(token)) {
      const tokenHash = await hashToken(token);
      const session = await withDb(env, (db) => getActiveSessionByTokenHash(db, tokenHash));
      if (!session) {
        throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      c.set("principalId", session.principalId);
      c.set("authKind", "guest");
      await next();
      return;
    }

    const auth = await verifyClerkRequestToken(c.req.header("Authorization"), env);
    const principalId = await withDb(env, (db) => ensureClerkPrincipal(db, auth.clerkUserId));
    c.set("principalId", principalId);
    c.set("authKind", "clerk");
    c.set("clerkUserId", auth.clerkUserId);
    if (auth.sessionId) c.set("clerkSessionId", auth.sessionId);
    await next();
  };
};

/** @deprecated Use requireAuth. Clerk remains one accepted credential. */
export const requireClerkAuth = requireAuth;
