import { defineCloudflareOptions } from "@sentry/cloudflare";
import type { EnvBindings } from "./lib/env";
import { scrubUnknown, sentryEnvironment } from "./lib/sentryScrub";

export default defineCloudflareOptions((env: EnvBindings) => {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return undefined;

  return {
    dsn,
    environment: sentryEnvironment(env.APP_ENV),
    tracesSampleRate: 1.0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: { deny: ["token"] },
      httpHeaders: { deny: ["authorization", "cookie", "Authorization", "Cookie", "x-disposable-session", "X-Disposable-Session"] },
    },
    initialScope: {
      tags: { service: "api" },
      attributes: { service: "api" },
    },
    beforeSend(event) {
      return scrubUnknown(event) as typeof event;
    },
    beforeSendTransaction(event) {
      return scrubUnknown(event) as typeof event;
    },
    beforeSendLog(log) {
      return scrubUnknown(log) as typeof log;
    },
  };
});
