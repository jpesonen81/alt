import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";

function readSentryAuthToken(): string | undefined {
  const fromEnv = process.env.SENTRY_AUTH_TOKEN?.trim();
  if (fromEnv) return fromEnv;

  try {
    const varsPath = resolve(dirname(fileURLToPath(import.meta.url)), "../.dev.vars");
    for (const rawLine of readFileSync(varsPath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || !line.startsWith("SENTRY_AUTH_TOKEN=")) continue;
      let value = line.slice("SENTRY_AUTH_TOKEN=".length).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1).trim();
      }
      return value || undefined;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

const sentryAuthToken = readSentryAuthToken();

export default defineConfig({
  plugins: [
    solid(),
    sentryVitePlugin({
      org: "munjuttu",
      project: "munjuttu",
      authToken: sentryAuthToken,
      disable: !sentryAuthToken,
      errorHandler(error) {
        console.warn(
          "[sentry] Source map upload failed; continuing the build.",
          error instanceof Error ? error.message : String(error),
        );
      },
      sourcemaps: {
        delete: true,
      },
    }),
  ],
  build: {
    sourcemap: sentryAuthToken ? "hidden" : false,
  },
});
