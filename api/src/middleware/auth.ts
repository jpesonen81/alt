import type { MiddlewareHandler } from "hono";
import { withDb } from "../db";
import {
  burnPrincipal,
  ensureClerkPrincipal,
  getActiveSessionByTokenHash,
  getPrincipal,
  isExpiredDisposable,
} from "../db/principals";
import { scheduleBurnCleanup } from "../lib/burnCleanup";
import { getBearerToken, verifyClerkRequestToken } from "../lib/clerk";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { hashToken, isGuestToken } from "../lib/guestToken";
import { isMissingSchemaError } from "../lib/schemaErrors";
import type { AppVariables } from "./requestContext";

export type AuthKind = "linked" | "disposable";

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
      let session;
      try {
        session = await withDb(env, (db) => getActiveSessionByTokenHash(db, tokenHash));
      } catch (error) {
        if (isMissingSchemaError(error)) {
          throw new AppError(
            503,
            "internal_error",
            "Diary storage is being upgraded. Try again shortly.",
          );
        }
        throw error;
      }
      if (!session) {
        throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      if (isExpiredDisposable(session.principal)) {
        const burned = await withDb(env, (database) => burnPrincipal(database, session.principalId));
        await scheduleBurnCleanup(c, c.env, burned);
        if (burned) {
          throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
        }
        const living = await withDb(env, (database) => getPrincipal(database, session.principalId));
        if (!living || isExpiredDisposable(living)) {
          throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
        }
      }
      c.set("principalId", session.principalId);
      c.set(
        "authKind",
        session.principal.kind === "linked" || session.principal.kind === "clerk" ? "linked" : "disposable",
      );
      await next();
      return;
    }

    const auth = await verifyClerkRequestToken(c.req.header("Authorization"), env);
    let principalId: string;
    try {
      const principal = await withDb(env, (db) => ensureClerkPrincipal(db, auth.clerkUserId));
      principalId = principal.id;
    } catch (error) {
      if (isMissingSchemaError(error)) {
        throw new AppError(
          503,
          "internal_error",
          "Diary storage is being upgraded. Try again shortly.",
        );
      }
      throw error;
    }
    c.set("principalId", principalId);
    c.set("authKind", "linked");
    c.set("clerkUserId", auth.clerkUserId);
    if (auth.sessionId) c.set("clerkSessionId", auth.sessionId);
    await next();
  };
};
