import type { MiddlewareHandler } from "hono";
import type { EnvBindings } from "../lib/env";
import { getEnv } from "../lib/env";

export type AppVariables = {
  requestId: string;
};

export const requestContext = (): MiddlewareHandler<{
  Bindings: EnvBindings;
  Variables: AppVariables;
}> => {
  return async (c, next) => {
    const requestId = c.req.header("x-request-id")?.trim() || crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);

    const start = Date.now();
    try {
      await next();
    } finally {
      const env = getEnv(c.env);
      // Structured, minimal log. No bodies/tokens/secrets.
      console.log(
        JSON.stringify({
          level: "info",
          msg: "request",
          requestId,
          method: c.req.method,
          path: new URL(c.req.url).pathname,
          status: c.res.status,
          durationMs: Date.now() - start,
          appEnv: env.APP_ENV,
        }),
      );
    }
  };
};
