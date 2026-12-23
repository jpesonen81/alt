import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { corsMiddleware } from "./middleware/cors";
import { requestContext } from "./middleware/requestContext";
import { AppError, errorBody } from "./lib/errors";
import type { EnvBindings } from "./lib/env";
import type { AppVariables } from "./middleware/requestContext";
import { healthRoutes } from "./routes/health";

export const app = new Hono<{ Bindings: EnvBindings; Variables: AppVariables }>();

app.use("*", requestContext());
app.use("*", corsMiddleware());

app.get("/", (c) => {
  return c.json({
    name: "munjuttu-api",
    status: "ok",
    docs: "See api/README.md",
    endpoints: ["/health/live", "/health/ready", "/api/entries (planned)"],
  });
});

app.route("/", healthRoutes);

// Placeholder for milestone 2+: real Clerk-authenticated entry routes.
app.all("/api/*", (c) => {
  throw new AppError(501, "not_implemented", `API route not implemented yet: ${c.req.method} ${new URL(c.req.url).pathname}`);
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
      : status === 409 ? "conflict"
      : status === 429 ? "rate_limited"
      : "internal_error";
    return c.json(errorBody(new AppError(status, code, err.message || "Request failed")), status);
  }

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
