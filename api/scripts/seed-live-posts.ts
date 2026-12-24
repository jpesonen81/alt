#!/usr/bin/env tsx

/**
 * Post as the seed Clerk users through the Worker API every 2-20 seconds,
 * and print matching Sentry API logs as they arrive.
 *
 * Usage:
 *   npm run seed:live -- --target local
 *   npm run seed:live -- --target local --count 1
 *   npm run seed:live -- --target testing --confirm
 */

import { faker } from "@faker-js/faker";
import { setTimeout as delay } from "node:timers/promises";
import {
  apiBaseUrl,
  assertLivePostAllowed,
  loadSeedSecrets,
  loadSentryLogsCredential,
  parseSeedArgs,
  sentryEnvironmentForTarget,
} from "./lib/seed-env";
import {
  createSeedClerkClient,
  mintSessionToken,
  requireSeedUsers,
  type SeededClerkUser,
} from "./lib/seed-clerk";
import { readFixture } from "./lib/seed-store";
import {
  assertSentryLogsReadable,
  formatPostLine,
  newLiveRequestId,
  nowIso,
  SentryLogTail,
} from "./lib/seed-sentry-logs";

const LIVE_TITLES = [
  "Another ordinary hour",
  "Something I noticed",
  "After the rain",
  "A short walk",
  "What I kept",
];
const LIVE_BODIES = [
  "The day moved in small pieces. I wrote this down before it blurred into the next thing.",
  "Nothing dramatic happened. The light changed, and I wanted to remember that it did.",
  "I made tea, answered one message, and left the rest for later.",
  "A conversation stayed with me longer than I expected. I am still sorting it out.",
  "The street was busy and I felt oddly calm inside it.",
];
const LIVE_MOODS = ["calm", "grateful", "tired", "curious", "steady"];
const IMAGE_FIXTURES = ["seed-1.webp", "seed-2.webp", "seed-3.webp"];
const SENTRY_WAIT_MS = 20_000;
const SENTRY_DRAIN_MS = 20_000;

type LiveCli = {
  stop: boolean;
};

type WorkerResult = {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  requestId: string;
  path: string;
};

async function main(): Promise<void> {
  const options = parseSeedArgs(process.argv.slice(2));
  if (options.reset) {
    throw new Error("seed:live does not reset data. Use npm run seed:reset.");
  }
  const baseUrl = apiBaseUrl(options.target, options.apiUrl);
  assertLivePostAllowed(options, baseUrl);

  const secrets = await loadSeedSecrets();
  const clerk = createSeedClerkClient(secrets.clerkSecretKey);
  const users = await requireSeedUsers(clerk);
  const tokens = new Map<string, string>();
  const state: LiveCli = { stop: false };

  const onStop = () => {
    state.stop = true;
    console.log(`\n${nowIso()} Stopping live seed posts...`);
  };
  process.on("SIGINT", onStop);
  process.on("SIGTERM", onStop);

  console.log(`${nowIso()} Munjuttu live seed posts (${options.target})`);
  console.log(`${nowIso()} API: ${baseUrl}`);
  console.log(`${nowIso()} Posting as seed users every 2-20 seconds. Press Ctrl+C to stop.`);

  if (options.dryRun) {
    console.log(`${nowIso()} Dry run: would post as ${users.map((user) => user.email).join(", ")}.`);
    return;
  }

  const sentry = await loadSentryLogsCredential();
  const sentryEnvironment = sentryEnvironmentForTarget(options.target);
  await assertSentryLogsReadable(sentry.token, sentry.source, sentryEnvironment);
  const tail = new SentryLogTail({
    token: sentry.token,
    environment: sentryEnvironment,
    startIso: new Date(Date.now() - 5_000).toISOString(),
    onLine: (line) => console.log(line),
  });
  console.log(`${nowIso()} Tailing Sentry API logs (${sentryEnvironment}) by request ID.`);

  await assertApiLive(baseUrl);
  tail.start();

  let posted = 0;
  try {
    while (!state.stop) {
      const user = faker.helpers.arrayElement(users);
      const created = await createLivePost(baseUrl, clerk, user, tokens, tail);
      posted += 1;
      console.log(
        `${nowIso()} posted  id=${created.id} user=${user.username} visibility=${created.visibility}${created.attached ? " image=yes" : ""}`,
      );

      if (options.count !== undefined && posted >= options.count) break;
      if (state.stop) break;

      const waitMs = faker.number.int({ min: 2_000, max: 20_000 });
      console.log(`${nowIso()} waiting ${Math.round(waitMs / 1000)}s`);
      await sleepInterruptible(waitMs, state);
    }
  } finally {
    await tail.stop(SENTRY_DRAIN_MS);
  }

  console.log(`${nowIso()} Live seed stopped after ${posted} post${posted === 1 ? "" : "s"}.`);
}

async function createLivePost(
  baseUrl: string,
  clerk: ReturnType<typeof createSeedClerkClient>,
  user: SeededClerkUser,
  tokens: Map<string, string>,
  tail: SentryLogTail,
): Promise<{ id: string; visibility: "private" | "public"; attached: boolean }> {
  const visibility = faker.number.int({ min: 1, max: 100 }) <= 70 ? "public" : "private";
  const payload = {
    title: faker.helpers.arrayElement(LIVE_TITLES),
    body: faker.helpers.arrayElement(LIVE_BODIES),
    mood: faker.helpers.arrayElement(LIVE_MOODS),
    visibility,
  };

  const created = await postEntry(baseUrl, clerk, user, tokens, payload, tail, false);
  if (created.status !== 201 || typeof created.json?.id !== "string") {
    throw new Error(`Worker create failed (${created.status}): ${created.text}`);
  }

  let attached = false;
  if (visibility === "public" && faker.number.int({ min: 1, max: 100 }) <= 30) {
    const fixture = faker.helpers.arrayElement(IMAGE_FIXTURES);
    const bytes = await readFixture(fixture);
    const upload = await workerRequest(
      baseUrl,
      `/api/entries/${created.json.id}/attachments`,
      {
        method: "POST",
        token: await tokenFor(clerk, user, tokens),
        body: bytes,
        headers: { "Content-Type": "image/webp" },
      },
    );
    printPost(upload, `user=${user.username}`);
    await waitForSentry(tail, upload.requestId);
    if (upload.status === 401 && tokens.has(user.clerkUserId)) {
      tokens.delete(user.clerkUserId);
      console.log(`${nowIso()} retry   image upload after 401 user=${user.username}`);
      const retried = await workerRequest(
        baseUrl,
        `/api/entries/${created.json.id}/attachments`,
        {
          method: "POST",
          token: await tokenFor(clerk, user, tokens),
          body: bytes,
          headers: { "Content-Type": "image/webp" },
        },
      );
      printPost(retried, `user=${user.username}`);
      await waitForSentry(tail, retried.requestId);
      if (retried.status !== 201) {
        throw new Error(`Worker image upload failed (${retried.status}): ${retried.text}`);
      }
    } else if (upload.status !== 201) {
      throw new Error(`Worker image upload failed (${upload.status}): ${upload.text}`);
    }
    attached = true;
  }

  return { id: created.json.id, visibility, attached };
}

async function postEntry(
  baseUrl: string,
  clerk: ReturnType<typeof createSeedClerkClient>,
  user: SeededClerkUser,
  tokens: Map<string, string>,
  payload: Record<string, string>,
  tail: SentryLogTail,
  retried: boolean,
): Promise<WorkerResult> {
  const created = await workerRequest(baseUrl, "/api/entries", {
    method: "POST",
    token: await tokenFor(clerk, user, tokens),
    body: JSON.stringify(payload),
    headers: { "Content-Type": "application/json" },
  });
  printPost(created, `user=${user.username}`);
  await waitForSentry(tail, created.requestId);
  if (!retried && created.status === 401 && tokens.has(user.clerkUserId)) {
    tokens.delete(user.clerkUserId);
    console.log(`${nowIso()} retry   create after 401 user=${user.username}`);
    return postEntry(baseUrl, clerk, user, tokens, payload, tail, true);
  }
  return created;
}

function printPost(result: WorkerResult, detail: string): void {
  console.log(
    formatPostLine({
      method: "POST",
      path: result.path,
      status: result.status,
      requestId: result.requestId,
      detail,
    }),
  );
}

async function waitForSentry(tail: SentryLogTail, requestId: string): Promise<void> {
  const found = await tail.waitForRequest(requestId, SENTRY_WAIT_MS);
  if (!found) {
    console.log(`${nowIso()} sentry  pending req=${requestId}`);
  }
}

async function tokenFor(
  clerk: ReturnType<typeof createSeedClerkClient>,
  user: SeededClerkUser,
  tokens: Map<string, string>,
): Promise<string> {
  const cached = tokens.get(user.clerkUserId);
  if (cached) return cached;
  const token = await mintSessionToken(clerk, user.clerkUserId);
  tokens.set(user.clerkUserId, token);
  return token;
}

async function assertApiLive(baseUrl: string): Promise<void> {
  try {
    const response = await fetch(`${baseUrl}/health/live`);
    if (!response.ok) {
      throw new Error(`Health check returned ${response.status}.`);
    }
  } catch (error) {
    throw new Error(
      `API is not reachable at ${baseUrl}. Start local cf dev first, or pass --api-url. ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

async function workerRequest(
  baseUrl: string,
  path: string,
  init: {
    method: string;
    token: string;
    body?: string | Uint8Array;
    headers?: Record<string, string>;
  },
): Promise<WorkerResult> {
  const requestId = newLiveRequestId();
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${init.token}`,
      "X-Request-Id": requestId,
      ...init.headers,
    },
    body: init.body,
  });
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return {
    status: response.status,
    json,
    text,
    requestId: response.headers.get("x-request-id")?.trim() || requestId,
    path,
  };
}

async function sleepInterruptible(ms: number, state: LiveCli): Promise<void> {
  const step = 250;
  let waited = 0;
  while (!state.stop && waited < ms) {
    const slice = Math.min(step, ms - waited);
    await delay(slice);
    waited += slice;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
