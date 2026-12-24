import type { MiddlewareHandler } from "hono";
import type { EnvBindings } from "../lib/env";
import { getEnv, isOriginAllowed, parseAllowedOrigins } from "../lib/env";

const ALLOW_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const ALLOW_HEADERS = "Authorization,Content-Type,Idempotency-Key,X-Request-Id,sentry-trace,baggage";

export const corsMiddleware = (): MiddlewareHandler<{ Bindings: EnvBindings }> => {
  return async (c, next) => {
    const origin = c.req.header("Origin");
    const allowlist = parseAllowedOrigins(getEnv(c.env).ALLOWED_ORIGINS);
    const allowed = origin ? isOriginAllowed(origin, allowlist) : false;

    if (origin && allowed) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Methods", ALLOW_METHODS);
      c.header("Access-Control-Allow-Headers", ALLOW_HEADERS);
      c.header("Access-Control-Max-Age", "86400");
      c.header("Vary", "Origin");
    }

    if (c.req.method === "OPTIONS") {
      // Preflight: no auth, no body. If origin is not allowlisted, omit CORS headers.
      return c.body(null, origin && allowed ? 204 : 403);
    }

    await next();
  };
};
