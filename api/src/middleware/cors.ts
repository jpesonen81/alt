import type { MiddlewareHandler } from "hono";
import type { EnvBindings } from "../lib/env";
import { getEnv, isOriginAllowed, parseAllowedOrigins } from "../lib/env";

const ALLOW_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const ALLOW_HEADERS =
  "Authorization,Content-Type,Idempotency-Key,X-Disposable-Session,X-Request-Id,sentry-trace,baggage";

function applyCorsHeaders(
  set: (name: string, value: string) => void,
  origin: string,
): void {
  set("Access-Control-Allow-Origin", origin);
  set("Access-Control-Allow-Methods", ALLOW_METHODS);
  set("Access-Control-Allow-Headers", ALLOW_HEADERS);
  set("Access-Control-Max-Age", "86400");
  set("Vary", "Origin");
}

export const corsMiddleware = (): MiddlewareHandler<{ Bindings: EnvBindings }> => {
  return async (c, next) => {
    const origin = c.req.header("Origin");
    const allowlist = parseAllowedOrigins(getEnv(c.env).ALLOWED_ORIGINS);
    const allowed = origin ? isOriginAllowed(origin, allowlist) : false;

    if (origin && allowed) {
      applyCorsHeaders((name, value) => c.header(name, value), origin);
    }

    if (c.req.method === "OPTIONS") {
      // Preflight: no auth, no body. If origin is not allowlisted, omit CORS headers.
      return c.body(null, origin && allowed ? 204 : 403);
    }

    await next();

    // Handlers that return `new Response()` replace Hono's response and drop
    // headers set before `next()`. Re-apply onto the final response so image
    // streams keep Access-Control-Allow-Origin for browser fetch().
    if (origin && allowed) {
      applyCorsHeaders((name, value) => {
        c.res.headers.set(name, value);
      }, origin);
    }
  };
};
