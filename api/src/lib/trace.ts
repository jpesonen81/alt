import * as Sentry from "@sentry/cloudflare";

export async function traceDependency<T>(
  name: string,
  op: string,
  operation: () => Promise<T>,
): Promise<T> {
  return Sentry.startSpan({ name, op }, operation);
}
