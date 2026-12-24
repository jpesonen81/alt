import { Hono } from "hono";
import type { EnvBindings } from "../lib/env";
import { getEnv, hasRedisConfig, hasTursoConfig } from "../lib/env";
import type { AppVariables } from "../middleware/requestContext";
import { checkTursoConnection } from "../db";

export const healthRoutes = new Hono<{ Bindings: EnvBindings; Variables: AppVariables }>();

healthRoutes.get("/health/live", (c) => {
  return c.json({
    status: "ok",
    service: "munjuttu-api",
    now: new Date().toISOString(),
  });
});

healthRoutes.get("/health/ready", async (c) => {
  const env = getEnv(c.env);
  const tursoConfigured = hasTursoConfig(env);
  const tursoOk = tursoConfigured && (await checkTursoConnection(env, c.get("requestId")));
  const checks = {
    config: {
      ok: Boolean(env.APP_ENV && env.ALLOWED_ORIGINS),
    },
    turso: {
      configured: tursoConfigured,
      ok: tursoOk,
    },
    redis: {
      configured: hasRedisConfig(env),
      // Redis is non-authoritative; missing/degraded should not block core Turso-backed ops.
      ok: true,
      degraded: !hasRedisConfig(env),
    },
    clerk: {
      configured: Boolean(env.CLERK_SECRET_KEY),
      // Auth not enforced on /health; real verification comes with auth middleware milestone.
      ok: true,
    },
  };

  const ready = checks.config.ok && checks.turso.ok;
  return c.json(
    {
      status: ready ? "ok" : "degraded",
      ready,
      service: "munjuttu-api",
      now: new Date().toISOString(),
      checks,
    },
    ready ? 200 : 503,
  );
});
