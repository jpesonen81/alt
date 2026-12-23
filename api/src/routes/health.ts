import { Hono } from "hono";
import type { EnvBindings } from "../lib/env";
import { getEnv, hasRedisConfig, hasTursoConfig } from "../lib/env";
import type { AppVariables } from "../middleware/requestContext";

export const healthRoutes = new Hono<{ Bindings: EnvBindings; Variables: AppVariables }>();

healthRoutes.get("/health/live", (c) => {
  return c.json({
    status: "ok",
    service: "munjuttu-api",
    now: new Date().toISOString(),
  });
});

healthRoutes.get("/health/ready", (c) => {
  const env = getEnv(c.env);
  const checks = {
    config: {
      ok: Boolean(env.APP_ENV && env.ALLOWED_ORIGINS),
    },
    turso: {
      configured: hasTursoConfig(env),
      // Milestone 1: config-level readiness only. Real connectivity check comes with DB layer.
      ok: hasTursoConfig(env),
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
