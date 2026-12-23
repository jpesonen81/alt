#!/usr/bin/env node

/**
 * Manual smoke test for Munjuttu API milestone 2 (Clerk auth).
 *
 * What it does:
 * 1. Starts `wrangler dev` for the API (unless --no-start)
 * 2. Checks /health/live
 * 3. Checks /api/entries without token => expects 401
 * 4. Optionally checks /api/entries with a Clerk token => expects 501 after auth
 *
 * Usage:
 *   cd api
 *   node scripts/manual-auth-test.mjs
 *   CLERK_TEST_TOKEN='...' node scripts/manual-auth-test.mjs
 *   node scripts/manual-auth-test.mjs --token '...'
 *   node scripts/manual-auth-test.mjs --url http://localhost:8787 --no-start
 *
 * Getting a token (same Clerk app as frontend):
 *   Sign in on the frontend, then run in browser console:
 *     await window.Clerk.session.getToken()
 */

import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name) => args.includes(name);

const baseUrl = (getArg("--url") || process.env.API_BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const noStart = has("--no-start");
const token = getArg("--token") || process.env.CLERK_TEST_TOKEN || process.env.CLERK_SESSION_TOKEN;
const port = new URL(baseUrl).port || "8787";

let devProc;
let devOutput = "";

function log(step, msg) {
  console.log(`\n[${step}] ${msg}`);
}

function fail(msg) {
  console.error(`\nFAIL: ${msg}`);
  if (devOutput.trim()) {
    console.error("\n--- wrangler dev output (tail) ---");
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

function startWranglerDev() {
  log("start", `Starting wrangler dev on port ${port}...`);
  devProc = spawn("npx", ["wrangler", "dev", "--port", port, "--ip", "127.0.0.1"], {
    cwd: new URL("..", import.meta.url),
    stdio: ["ignore", "pipe", "pipe"],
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
      devOutput += `\n[wrangler exited with code ${code}]`;
    }
  });
}

async function stopWranglerDev() {
  if (!devProc || devProc.killed) return;
  log("stop", "Stopping wrangler dev...");
  devProc.kill("SIGTERM");
  await delay(500);
  if (!devProc.killed) devProc.kill("SIGKILL");
}

async function main() {
  console.log("Munjuttu API manual auth test");
  console.log(`Base URL: ${baseUrl}`);
  console.log(`Token provided: ${token ? "yes" : "no"}`);

  if (!noStart) startWranglerDev();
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
      console.log("To test authenticated path, get a token from the signed-in frontend:");
      console.log("  await window.Clerk.session.getToken()");
      console.log("Then run:");
      console.log("  CLERK_TEST_TOKEN='<token>' node scripts/manual-auth-test.mjs");
      console.log("\nPASS (unauthenticated checks). Authenticated check skipped.");
      return;
    }

    log("3", "Calling /api/entries with bearer token (expect 501 after auth)");
    const authed = await fetchJson("/api/entries", {
      headers: { Authorization: `Bearer ${token}` },
    });
    console.log(`status=${authed.res.status}`);
    console.log(authed.text);
    if (authed.res.status !== 501 || authed.json?.error?.code !== "not_implemented") {
      throw new Error(
        "Expected authenticated /api/entries to return 501 not_implemented (auth passed, CRUD not built yet). " +
          "If you got 401, the token is invalid/expired or from a different Clerk app.",
      );
    }

    console.log("\nPASS (health + unauthenticated 401 + authenticated 501). ");
  } finally {
    if (!noStart) await stopWranglerDev();
  }
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
