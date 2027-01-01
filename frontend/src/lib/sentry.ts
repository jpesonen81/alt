import * as Sentry from "@sentry/solid/solid2";

const FILTERED = "[Filtered]";
const SENSITIVE_KEY =
  /^(title|body|mood)$|token|password|passwd|secret|authorization|cookie|jwt|clerk|idempotency|session|owner|principal|credential|apikey|email/i;

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, "");
  return SENSITIVE_KEY.test(normalized);
}

function scrubString(value: string): string {
  return value
    .replace(/([?&]token=)[^&]*/gi, `$1${FILTERED}`)
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, `Bearer ${FILTERED}`)
    .replace(/mnj_anon_[A-Za-z0-9._-]+/g, FILTERED)
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, FILTERED)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, FILTERED);
}

export function scrubSentryValue(value: unknown, key?: string, depth = 0): unknown {
  if (key && isSensitiveKey(key)) return FILTERED;
  if (depth > 10) return "[Truncated]";
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map((item) => scrubSentryValue(item, undefined, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
      out[entryKey] = scrubSentryValue(entryValue, entryKey, depth + 1);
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
    tracesSampleRate: import.meta.env.DEV ? 1.0 : 0.2,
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
      return scrubSentryValue(event) as typeof event;
    },
    beforeSendTransaction(event) {
      return scrubSentryValue(event) as typeof event;
    },
    beforeSendLog(log) {
      return scrubSentryValue(log) as typeof log;
    },
  });
}

export function logFrontendWarning(message: string, attributes?: Record<string, string | number | boolean>): void {
  if (!import.meta.env.VITE_SENTRY_DSN?.trim()) return;
  Sentry.logger.warn(message, { service: "frontend", ...attributes });
}
