import type { MiddlewareHandler } from "hono";
import { verifyClerkRequestToken } from "../lib/clerk";
import { getEnv, type EnvBindings } from "../lib/env";
import type { AppVariables } from "./requestContext";

export type AuthVariables = AppVariables & {
  clerkUserId: string;
  clerkSessionId?: string;
};

export const requireClerkAuth = (): MiddlewareHandler<{
  Bindings: EnvBindings;
  Variables: AuthVariables;
}> => {
  return async (c, next) => {
    const env = getEnv(c.env);
    const auth = await verifyClerkRequestToken(c.req.header("Authorization"), env);
    c.set("clerkUserId", auth.clerkUserId);
    if (auth.sessionId) c.set("clerkSessionId", auth.sessionId);
    await next();
  };
};
