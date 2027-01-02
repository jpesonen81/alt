const FILTERED = "[Filtered]";
const SENSITIVE_KEY =
  /^(title|body|mood|authorization|cookie|cookies|token|password|secret|jwt|clerk.*|sql|x-disposable-session|disposable.*)$/i;

function scrubString(value: string): string {
  return value
    .replace(/([?&]token=)[^&]*/gi, `$1${FILTERED}`)
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, `Bearer ${FILTERED}`);
}

export function scrubUnknown(value: unknown, key?: string): unknown {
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

export function sentryEnvironment(appEnv: string | undefined): string {
  if (!appEnv || appEnv === "development" || appEnv === "test") return "development";
  if (appEnv === "testing") return "testing";
  return "testing";
}
