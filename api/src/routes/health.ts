import { Hono } from "hono";
import type { EnvBindings } from "../lib/env";
import { checkBlobConnection, hasBlobConfig } from "../lib/blob";
import { getEnv, hasRedisConfig, hasTursoConfig } from "../lib/env";
import { checkRedisConnection } from "../lib/realtime";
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
  const redisConfigured = hasRedisConfig(env);
  const blobConfigured = hasBlobConfig(env);
  const tursoOk = tursoConfigured && (await checkTursoConnection(env, c.get("requestId")));
  const redisOk = redisConfigured
    ? env.APP_ENV === "test" || (await checkRedisConnection(env, c.get("requestId")))
    : false;
  const blobOk = blobConfigured ? await checkBlobConnection(env, c.get("requestId")) : false;
  const checks = {
    config: {
      ok: Boolean(env.APP_ENV && env.ALLOWED_ORIGINS),
    },
    turso: {
      configured: tursoConfigured,
      ok: tursoOk,
    },
    redis: {
      configured: redisConfigured,
      // Redis is non-authoritative; missing/degraded should not block core Turso-backed ops.
      ok: redisConfigured ? redisOk : true,
      degraded: !redisConfigured || !redisOk,
    },
    clerk: {
      configured: Boolean(env.CLERK_SECRET_KEY),
      // Auth not enforced on /health; real verification comes with auth middleware milestone.
      ok: true,
    },
    blob: {
      configured: blobConfigured,
      // Blob is non-authoritative for core Turso readiness.
      ok: blobConfigured ? blobOk : true,
      degraded: !blobConfigured || !blobOk,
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
