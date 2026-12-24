import * as Sentry from "@sentry/solid/solid2";

const FILTERED = "[Filtered]";
const SENSITIVE_KEY =
  /^(title|body|mood|authorization|cookie|cookies|token|password|secret|jwt|clerk.*)$/i;

function scrubString(value: string): string {
  return value
    .replace(/([?&]token=)[^&]*/gi, `$1${FILTERED}`)
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, `Bearer ${FILTERED}`);
}

function scrubUnknown(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY.test(key)) return FILTERED;
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map((item) => scrubUnknown(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
      out[entryKey] = scrubUnknown(entryValue, entryKey);
    }
    return out;
  }
  return value;
}

export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  if (!dsn) return;

  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
  const environment =
    import.meta.env.VITE_SENTRY_ENVIRONMENT?.trim() ||
    (import.meta.env.DEV ? "development" : "testing");

  Sentry.init({
    dsn,
    environment,
    tracesSampleRate: 1.0,
    integrations: [Sentry.browserTracingIntegration()],
    tracePropagationTargets: [
      "localhost",
      /^https:\/\/munjuttu-api\.munjuttu\.workers\.dev/,
      ...(apiBaseUrl ? [apiBaseUrl] : []),
    ],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: { deny: ["token"] },
      httpHeaders: { deny: ["authorization", "cookie", "Authorization", "Cookie"] },
    },
    initialScope: {
      tags: { service: "frontend" },
      attributes: { service: "frontend" },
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
  });
}

export function logFrontendWarning(message: string, attributes?: Record<string, string | number | boolean>): void {
  if (!import.meta.env.VITE_SENTRY_DSN?.trim()) return;
  Sentry.logger.warn(message, { service: "frontend", ...attributes });
}
