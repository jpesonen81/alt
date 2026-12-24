import * as Sentry from "@sentry/cloudflare";
import type { MiddlewareHandler } from "hono";
import type { EnvBindings } from "../lib/env";
import { getEnv } from "../lib/env";
import { logApi } from "../lib/log";

export type AppVariables = {
  requestId: string;
};

// Short identifier only: letters, digits, `.`, `_`, `-`, max 64 chars.
// Accepts UUIDs, `req_root`, and frontend fallback `req-<timestamp>`.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function resolveRequestId(header: string | undefined): string {
  const candidate = header?.trim() ?? "";
  return REQUEST_ID_PATTERN.test(candidate) ? candidate : crypto.randomUUID();
}

export const requestContext = (): MiddlewareHandler<{
  Bindings: EnvBindings;
  Variables: AppVariables;
}> => {
  return async (c, next) => {
    const requestId = resolveRequestId(c.req.header("x-request-id"));
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    Sentry.setAttribute("requestId", requestId);
    Sentry.setAttribute("service", "api");

    const start = Date.now();
    try {
      await next();
    } finally {
      const env = getEnv(c.env);
      const path = new URL(c.req.url).pathname;
      const durationMs = Date.now() - start;
      const status = c.res.status;
      // Structured, minimal log. No bodies/tokens/secrets.
      console.log(
        JSON.stringify({
          level: "info",
          msg: "request",
          requestId,
          method: c.req.method,
          path,
          status,
          durationMs,
          appEnv: env.APP_ENV,
        }),
      );
      if (path !== "/health/live" && path !== "/health/ready") {
        logApi("info", "request", {
          requestId,
          method: c.req.method,
          path,
          status,
          durationMs,
        });
      }
    }
  };
};
