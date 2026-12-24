import * as Sentry from "@sentry/cloudflare";

type LogAttributes = Record<string, string | number | boolean>;

export function logApi(
  level: "info" | "warn" | "error",
  message: string,
  attributes: LogAttributes = {},
): void {
  Sentry.logger[level](message, { service: "api", ...attributes });
}
