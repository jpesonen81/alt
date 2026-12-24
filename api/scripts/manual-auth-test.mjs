#!/usr/bin/env node

/**
 * Manual smoke test for Munjuttu API milestone 2 (Clerk auth).
 *
 * What it does:
 * 1. Starts `cf dev` for the API (unless --no-start)
 * 2. Checks /health/live
 * 3. Checks /api/entries without token => expects 401
 * 4. Gets a Clerk session token (via Clerk Backend API, unless --token is given)
 *    and checks /api/entries with it => expects 200 with Turso, or 500 when Turso is unavailable
 *
 * Usage:
 *   cd api
 *   node scripts/manual-auth-test.mjs
 *   node scripts/manual-auth-test.mjs --print-token
 *   node scripts/manual-auth-test.mjs --token '<token>'
 *   node scripts/manual-auth-test.mjs --user-id 'user_...' --create-test-user
 *   node scripts/manual-auth-test.mjs --url http://localhost:8787 --no-start
 *
 * Token sources (in order):
 *   1. --token <token>
 *   2. CLERK_TEST_TOKEN or CLERK_SESSION_TOKEN env var
 *   3. Clerk Backend API using CLERK_SECRET_KEY from env or api/.dev.vars:
 *      - picks --user-id or the newest Clerk user in the dev instance
 *      - reuses an active session, or creates one for that user
 *      - calls sessions.getToken(sessionId) to obtain a fresh session JWT
 *      - with --create-test-user, creates a throwaway test user if none exist
 *
 * Never prints the secret key, and only prints the token with --print-token.
 */

import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createClerkClient } from "@clerk/backend";

const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name) => args.includes(name);

const baseUrl = (getArg("--url") || process.env.API_BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const noStart = has("--no-start");
const printToken = has("--print-token");
const noAutoToken = has("--no-auto-token");
const createTestUser = has("--create-test-user");
const userIdArg = getArg("--user-id");
const explicitToken = getArg("--token") || process.env.CLERK_TEST_TOKEN || process.env.CLERK_SESSION_TOKEN;
const port = new URL(baseUrl).port || "8787";

let devProc;
let devOutput = "";

function log(step, msg) {
  console.log(`\n[${step}] ${msg}`);
}

function fail(msg) {
  console.error(`\nFAIL: ${msg}`);
  if (devOutput.trim()) {
    console.error("\n--- cf dev output (tail) ---");
    console.error(devOutput.split("\n").slice(-60).join("\n"));
  }
  process.exitCode = 1;
}

async function fetchJson(path, init) {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { res, text, json };
}

async function waitForHealth(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const { res, json } = await fetchJson("/health/live");
      if (res.status === 200 && json?.status === "ok") return;
    } catch {
      // server not up yet
    }
    await delay(500);
  }
  throw new Error(`API did not become healthy at ${baseUrl} within ${timeoutMs}ms`);
}

function parseDevVars(content) {
  const vars = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key) vars[key] = value;
  }
  return vars;
}

async function getClerkSecretKey() {
  if (process.env.CLERK_SECRET_KEY) return process.env.CLERK_SECRET_KEY;

  try {
    const vars = parseDevVars(await readFile(new URL("../.dev.vars", import.meta.url), "utf8"));
    if (vars.CLERK_SECRET_KEY) return vars.CLERK_SECRET_KEY;
    if (vars.CLERK_SECERT_KEY) {
      console.warn("Warning: api/.dev.vars has CLERK_SECERT_KEY (typo); cf dev expects CLERK_SECRET_KEY.");
      return vars.CLERK_SECERT_KEY;
    }
  } catch {
    // No local .dev.vars file; handled by caller.
  }
  return null;
}

async function getClerkSessionToken(secretKey) {
  const clerk = createClerkClient({ secretKey });

  let targetUser;
  if (userIdArg) {
    targetUser = await clerk.users.getUser(userIdArg);
  } else {
    const users = await clerk.users.getUserList({ limit: 1 });
    targetUser = users.data[0];
    if (!targetUser && createTestUser) {
      const stamp = Date.now();
      const email = `munjuttu-smoke-${stamp}@example.com`;
      const username = `smoke_${stamp}`;
      log("token", `No Clerk users found; creating a test user (${email})...`);
      targetUser = await clerk.users.createUser({
        emailAddress: [email],
        username,
        // Instance may require a username + password; skip strength checks for a throwaway test user.
        password: `SmokeTest!${stamp}`,
        skipPasswordChecks: true,
        skipLegalChecks: true,
      });
    }
  }

  if (!targetUser) {
    throw new Error(
      "No Clerk users in this dev instance. Sign in once on the frontend first, " +
        "or re-run with --create-test-user (creates a throwaway test user).",
    );
  }

  let sessionId;
  const sessions = await clerk.sessions.getSessionList({
    userId: targetUser.id,
    status: "active",
    limit: 1,
  });
  if (sessions.data[0]) {
    sessionId = sessions.data[0].id;
    log("token", `Using existing active Clerk session for user ${targetUser.id}`);
  } else {
    const session = await clerk.sessions.createSession({ userId: targetUser.id });
    sessionId = session.id;
    log("token", `Created a new Clerk session for user ${targetUser.id}`);
  }

  const jwt = await clerk.sessions.getToken(sessionId);
  if (!jwt?.jwt) throw new Error("Clerk Backend API did not return a session token.");
  return jwt.jwt;
}

function printManualTokenInstructions() {
  console.log("To get a token manually, sign in on the frontend and run in browser console:");
  console.log("  await window.Clerk.session.getToken()");
  console.log("Then run:");
  console.log("  node scripts/manual-auth-test.mjs --token '<token>'");
}

async function resolveCfBin() {
  const apiDir = new URL("..", import.meta.url);
  const binPath = new URL("node_modules/.bin/cf", apiDir);
  try {
    await stat(binPath);
    return { cmd: binPath.pathname, args: ["dev", "--", "--host", "127.0.0.1", "--port", port] };
  } catch {
    return { cmd: "cf", args: ["dev", "--", "--host", "127.0.0.1", "--port", port] };
  }
}

async function startCfDev() {
  log("start", `Starting cf dev on port ${port}...`);
  const { cmd, args: cfArgs } = await resolveCfBin();
  // detached puts cf + dev server in their own process group so we can clean up the whole tree.
  devProc = spawn(cmd, cfArgs, {
    cwd: new URL("..", import.meta.url),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: process.env,
  });

  const onData = (chunk) => {
    const s = String(chunk);
    devOutput += s;
    if (devOutput.length > 20000) devOutput = devOutput.slice(-20000);
    // Keep output quiet by default; uncomment for debugging:
    // process.stdout.write(s);
  };
  devProc.stdout.on("data", onData);
  devProc.stderr.on("data", onData);
  devProc.on("exit", (code) => {
    if (!process.exitCode && code !== 0 && code !== null) {
      // Only noisy if we didn't already finish.
      devOutput += `\n[cf exited with code ${code}]`;
    }
  });
}

async function stopCfDev() {
  if (!devProc || devProc.killed) return;
  log("stop", "Stopping cf dev...");
  const killGroup = (signal) => {
    try {
      if (process.platform !== "win32" && devProc.pid) process.kill(-devProc.pid, signal);
      else devProc.kill(signal);
    } catch {
      // Process group already gone.
    }
  };
  killGroup("SIGTERM");
  await delay(500);
  killGroup("SIGKILL");
  devProc.stdout?.destroy();
  devProc.stderr?.destroy();
}

async function main() {
  console.log("Munjuttu API manual auth test");
  console.log(`Base URL: ${baseUrl}`);

  let token = explicitToken;
  let tokenSource = explicitToken ? "explicit (--token / env)" : "none";

  if (!token && !noAutoToken) {
    const secretKey = await getClerkSecretKey();
    if (secretKey) {
      try {
        log("token", "Getting a Clerk session token via Clerk Backend API...");
        token = await getClerkSessionToken(secretKey);
        tokenSource = "Clerk Backend API";
      } catch (err) {
        const clerkErrors = Array.isArray(err?.errors) && err.errors.length
          ? `: ${err.errors.map((e) => e.longMessage || e.message || e.code).join("; ")}`
          : "";
        console.warn(
          `\nWarning: could not obtain a Clerk session token: ${err instanceof Error ? err.message : String(err)}${clerkErrors}`,
        );
      }
    } else {
      console.warn("\nWarning: CLERK_SECRET_KEY not found in env or api/.dev.vars; cannot auto-get a token.");
    }
  }

  console.log(`Token source: ${tokenSource}`);
  if (printToken && token) {
    console.log(`Clerk session token: ${token}`);
  }

  if (!noStart) await startCfDev();
  try {
    log("1", "Waiting for /health/live");
    await waitForHealth();
    const health = await fetchJson("/health/live");
    console.log(`status=${health.res.status}`);
    console.log(health.text);
    if (health.res.status !== 200 || health.json?.status !== "ok") {
      throw new Error("Expected /health/live to return 200 {status:'ok'}");
    }

    log("2", "Calling /api/entries without token (expect 401)");
    const noAuth = await fetchJson("/api/entries");
    console.log(`status=${noAuth.res.status}`);
    console.log(noAuth.text);
    if (noAuth.res.status !== 401 || noAuth.json?.error?.code !== "unauthorized") {
      throw new Error("Expected /api/entries without token to return 401 unauthorized");
    }

    if (!token) {
      log("3", "Skipping authenticated call (no token).");
      printManualTokenInstructions();
      console.log("\nPASS (unauthenticated checks). Authenticated check skipped.");
      return;
    }

    log("3", "Calling /api/entries with bearer token (expect 200 with Turso or 500 when unavailable)");
    const authed = await fetchJson("/api/entries", {
      headers: { Authorization: `Bearer ${token}` },
    });
    console.log(`status=${authed.res.status}`);
    console.log(authed.text);
    const reachedEntriesRoute =
      (authed.res.status === 200 && Array.isArray(authed.json?.items)) ||
      (authed.res.status === 500 &&
        authed.json?.error?.code === "internal_error" &&
        authed.json?.error?.message === "Internal server error");
    if (!reachedEntriesRoute) {
      throw new Error(
        "Expected authenticated /api/entries to reach the route (200 with Turso, or 500 internal_error when Turso is unavailable). " +
          "If you got 401, the token is invalid/expired or from a different Clerk app; " +
          "if you got a Clerk configuration error, check CLERK_SECRET_KEY in api/.dev.vars.",
      );
    }

    console.log("\nPASS (health + unauthenticated 401 + authenticated route reached).");
  } finally {
    if (!noStart) await stopCfDev();
  }
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
