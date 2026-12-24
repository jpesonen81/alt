const SENTRY_LOGS_URL = "https://de.sentry.io/api/0/organizations/munjuttu/events/";
const SENTRY_PROJECT = "munjuttu";
const POLL_MS = 1_000;
const LOG_LOOKBACK_MS = 60_000;
const MAX_LOG_PAGES = 20;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const SENTRY_LOG_FIELDS = [
  "id",
  "timestamp",
  "message",
  "severity",
  "service",
  "environment",
  "requestId",
  "http.request.method",
  "path",
  "tags[status,number]",
  "tags[durationMs,number]",
] as const;

export type SentryLogRow = {
  id: string;
  timestamp: string;
  message: string;
  severity: string;
  requestId: string;
  method: string;
  path: string;
  status?: number;
  durationMs?: number;
};

export function nowIso(): string {
  return new Date().toISOString();
}

export function newLiveRequestId(): string {
  const id = `seedlive-${Date.now().toString(36)}-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  if (!REQUEST_ID_PATTERN.test(id)) {
    throw new Error("Generated live request ID failed Worker validation.");
  }
  return id;
}

export function isLiveRequestId(value: string): boolean {
  return REQUEST_ID_PATTERN.test(value);
}

export function sentryLogsQueryUrl(options: {
  environment: string;
  startIso: string;
  endIso?: string;
  cursor?: string;
}): string {
  const params = new URLSearchParams();
  params.set("dataset", "logs");
  params.set("project", SENTRY_PROJECT);
  params.set("start", options.startIso);
  params.set("end", options.endIso ?? nowIso());
  params.set("query", `service:api environment:${options.environment}`);
  params.set("sort", "timestamp");
  params.set("per_page", "100");
  if (options.cursor) params.set("cursor", options.cursor);
  for (const field of SENTRY_LOG_FIELDS) params.append("field", field);
  return `${SENTRY_LOGS_URL}?${params.toString()}`;
}

export function sentryNextCursor(linkHeader: string | null): string | undefined {
  if (!linkHeader) return undefined;
  for (const part of linkHeader.split(/,\s*(?=<)/)) {
    if (!/rel="next"/.test(part) || /results="false"/.test(part)) continue;
    const named = part.match(/cursor="([^"]+)"/)?.[1];
    const fromUrl = part.match(/[?&]cursor=([^&>]+)/)?.[1];
    const cursor = named ?? fromUrl;
    if (cursor) return decodeURIComponent(cursor);
  }
  return undefined;
}

export function parseSentryLogRow(raw: unknown): SentryLogRow | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = asString(row.id);
  const timestamp = asString(row.timestamp);
  const message = asString(row.message);
  if (!id || !timestamp || !message) return null;
  return {
    id,
    timestamp: normalizeTimestamp(timestamp),
    message,
    severity: asString(row.severity) || "info",
    requestId: asString(row.requestId),
    method: asString(row["http.request.method"]),
    path: asString(row.path),
    status: asNumber(row["tags[status,number]"]) ?? asNumber(row.status),
    durationMs: asNumber(row["tags[durationMs,number]"]) ?? asNumber(row.durationMs),
  };
}

export function formatPostLine(input: {
  timestamp?: string;
  method: string;
  path: string;
  status: number;
  requestId: string;
  detail?: string;
}): string {
  const detail = input.detail ? ` ${input.detail}` : "";
  return `${input.timestamp ?? nowIso()} post    ${input.method} ${input.path} status=${input.status} req=${input.requestId}${detail}`;
}

export function formatSentryLine(row: SentryLogRow): string {
  const parts = [row.timestamp, "sentry ", row.severity, row.message];
  if (row.method) parts.push(row.method);
  if (row.path) parts.push(row.path);
  if (row.status !== undefined) parts.push(`status=${row.status}`);
  if (row.durationMs !== undefined) parts.push(`${row.durationMs}ms`);
  if (row.requestId) parts.push(`req=${row.requestId}`);
  return parts.join(" ");
}

export async function fetchSentryLogs(
  token: string,
  options: { environment: string; startIso: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SentryLogRow[]> {
  const endIso = nowIso();
  const collected: SentryLogRow[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_LOG_PAGES; page += 1) {
    const response = await fetchImpl(sentryLogsQueryUrl({ ...options, endIso, cursor }), {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      throw new Error(`Sentry log query failed (${response.status}).`);
    }
    const payload = (await response.json()) as { data?: unknown };
    const rows = Array.isArray(payload.data) ? payload.data : [];
    collected.push(...rows.map(parseSentryLogRow).filter((row): row is SentryLogRow => row !== null));
    const next = sentryNextCursor(response.headers.get("link"));
    if (!next) return collected;
    cursor = next;
  }

  throw new Error("Sentry log query exceeded the page limit.");
}

export async function assertSentryLogsReadable(
  token: string,
  source: string,
  environment: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const startIso = new Date(Date.now() - 60_000).toISOString();
  try {
    await fetchSentryLogs(token, { environment, startIso }, fetchImpl);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("(401)") || message.includes("(403)")) {
      throw new Error(
        `${message.replace(/\.$/, "")} using ${source}. Sentry log queries need a token with org:read. The source-map SENTRY_AUTH_TOKEN cannot read logs; set SENTRY_LOGS_TOKEN in gitignored .dev.vars.`,
      );
    }
    throw error;
  }
}

export class SentryLogTail {
  private readonly seenIds = new Set<string>();
  private readonly seenRequestIds = new Set<string>();
  private readonly waiters = new Map<string, Array<(found: boolean) => void>>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private polling = false;
  private warned = false;

  constructor(
    private readonly options: {
      token: string;
      environment: string;
      startIso: string;
      onLine: (line: string) => void;
      fetchImpl?: typeof fetch;
    },
  ) {}

  start(): void {
    void this.poll();
    this.timer = setInterval(() => {
      void this.poll();
    }, POLL_MS);
  }

  async waitForRequest(requestId: string, timeoutMs: number): Promise<boolean> {
    if (this.seenRequestIds.has(requestId)) return true;
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.removeWaiter(requestId, onFound);
        resolve(this.seenRequestIds.has(requestId));
      }, timeoutMs);
      const onFound = (found: boolean) => {
        clearTimeout(timer);
        resolve(found);
      };
      const list = this.waiters.get(requestId) ?? [];
      list.push(onFound);
      this.waiters.set(requestId, list);
    });
  }

  async stop(drainMs: number): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    const deadline = Date.now() + drainMs;
    while (Date.now() < deadline) {
      await this.poll();
      if (this.waiters.size === 0) break;
      await delay(250);
    }
    await this.poll();
    for (const [requestId, list] of this.waiters) {
      for (const waiter of list) waiter(this.seenRequestIds.has(requestId));
    }
    this.waiters.clear();
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const rows = await fetchSentryLogs(
        this.options.token,
        { environment: this.options.environment, startIso: this.queryStartIso() },
        this.options.fetchImpl ?? fetch,
      );
      for (const row of rows) {
        if (this.seenIds.has(row.id)) continue;
        this.seenIds.add(row.id);
        this.options.onLine(formatSentryLine(row));
        if (row.requestId && row.message === "request") {
          this.seenRequestIds.add(row.requestId);
          const list = this.waiters.get(row.requestId) ?? [];
          this.waiters.delete(row.requestId);
          for (const waiter of list) waiter(true);
        }
      }
    } catch (error) {
      if (!this.warned) {
        this.warned = true;
        const message = error instanceof Error ? error.message : String(error);
        this.options.onLine(`${nowIso()} sentry  poll failed: ${message}`);
      }
    } finally {
      this.polling = false;
    }
  }

  private queryStartIso(): string {
    const lookback = new Date(Date.now() - LOG_LOOKBACK_MS).toISOString();
    return lookback > this.options.startIso ? lookback : this.options.startIso;
  }

  private removeWaiter(requestId: string, waiter: (found: boolean) => void): void {
    const list = this.waiters.get(requestId);
    if (!list) return;
    const next = list.filter((item) => item !== waiter);
    if (next.length === 0) this.waiters.delete(requestId);
    else this.waiters.set(requestId, next);
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function normalizeTimestamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
