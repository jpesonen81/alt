import * as Sentry from "@sentry/cloudflare";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { corsMiddleware } from "./middleware/cors";
import { requireAuth, type AuthVariables } from "./middleware/auth";
import { requestContext } from "./middleware/requestContext";
import { AppError, errorBody } from "./lib/errors";
import type { EnvBindings } from "./lib/env";
import { logApi } from "./lib/log";
import { healthRoutes } from "./routes/health";
import { entryRoutes } from "./routes/entries";
import { postRoutes } from "./routes/posts";
import { sessionRoutes } from "./routes/sessions";
import { meRoutes } from "./routes/me";
import { exportRoutes } from "./routes/export";
import { friendRoutes } from "./routes/friends";

export const app = new Hono<{ Bindings: EnvBindings; Variables: AuthVariables }>();

app.use("*", requestContext());
app.use("*", corsMiddleware());

app.get("/", (c) => {
  return c.json({
    name: "munjuttu-api",
    status: "ok",
    docs: "See api/README.md",
    endpoints: [
      "/health/live",
      "/health/ready",
      "/api/entries (auth required)",
      "/api/sessions/disposable/random",
      "/api/sessions/disposable",
      "/api/sessions/disposable/register",
      "/api/me",
      "/api/me/link",
      "/api/export",
      "/api/friends (auth required)",
      "/api/friends/feed (auth required)",
      "/api/posts",
      "/api/posts/:id",
      "/api/posts/random",
      "/api/posts/:id/attachments/:attachmentId",
    ],
  });
});

app.route("/", healthRoutes);

function isPublicPostRead(method: string, pathname: string): boolean {
  return (
    method === "GET" &&
    (pathname === "/api/posts" ||
      pathname === "/api/posts/" ||
      pathname === "/api/posts/random" ||
      /^\/api\/posts\/[^/]+$/.test(pathname) ||
      /^\/api\/posts\/[^/]+\/attachments\/[^/]+$/.test(pathname))
  );
}

function isUnauthenticatedSessionCreate(method: string, pathname: string): boolean {
  return (
    method === "POST" &&
    (pathname === "/api/sessions/disposable" ||
      pathname === "/api/sessions/disposable/random" ||
      pathname === "/api/sessions/disposable/register")
  );
}

function isDisposableAccountLink(method: string, pathname: string): boolean {
  return method === "POST" && pathname === "/api/me/link";
}

// Public post reads and disposable session creation skip auth.
// Account linking verifies both a Clerk token and a disposable session itself.
// Every other /api/* route still requires a verified Clerk or Worker session.
app.use("/api/*", async (c, next) => {
  const pathname = new URL(c.req.url).pathname;
  if (
    isPublicPostRead(c.req.method, pathname) ||
    isUnauthenticatedSessionCreate(c.req.method, pathname) ||
    isDisposableAccountLink(c.req.method, pathname)
  ) {
    await next();
    return;
  }
  return requireAuth()(c, next);
});
app.route("/api/sessions", sessionRoutes);
app.route("/api/me", meRoutes);
app.route("/api/export", exportRoutes);
app.route("/api/friends", friendRoutes);
app.route("/api/entries", entryRoutes);
app.route("/api/posts", postRoutes);

// Other API routes remain planned.
app.all("/api/*", (c) => {
  // Auth has already passed (principalId is set by middleware).
  throw new AppError(
    501,
    "not_implemented",
    `Authenticated API route not implemented yet: ${c.req.method} ${new URL(c.req.url).pathname}`,
  );
});

app.notFound((c) => {
  return c.json(
    errorBody(new AppError(404, "not_found", `Route not found: ${c.req.method} ${new URL(c.req.url).pathname}`)),
    404,
  );
});

app.onError((err, c) => {
  if (err instanceof AppError) {
    return c.json(errorBody(err), err.status);
  }

  if (err instanceof HTTPException) {
    const status = err.status;
    const code =
      status === 400 ? "bad_request"
      : status === 401 ? "unauthorized"
      : status === 403 ? "forbidden"
      : status === 404 ? "not_found"
      : status === 405 ? "method_not_allowed"
      : status === 409 ? "conflict"
      : status === 413 ? "payload_too_large"
      : status === 429 ? "rate_limited"
      : "internal_error";
    return c.json(errorBody(new AppError(status, code, err.message || "Request failed")), status);
  }

  Sentry.captureException(err);
  logApi("error", "unhandled_error", {
    requestId: c.get("requestId"),
    errorName: err instanceof Error ? err.name : "Error",
  });
  console.error(
    JSON.stringify({
      level: "error",
      msg: "unhandled_error",
      requestId: c.get("requestId"),
      // Do not leak stack/provider details to clients.
      errorName: err instanceof Error ? err.name : "Error",
    }),
  );

  return c.json(errorBody(new AppError(500, "internal_error", "Internal server error")), 500);
});

export default app;
