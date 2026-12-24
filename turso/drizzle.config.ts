import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "drizzle-kit";

function parseDevVars(content: string): Record<string, string> {
  const vars: Record<string, string> = {};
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

function readCredential(key: string): string {
  const fromEnv = process.env[key]?.trim();
  if (fromEnv) return fromEnv;
  try {
    const fileVars = parseDevVars(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../.dev.vars"), "utf8"),
    );
    return fileVars[key]?.trim() || "";
  } catch {
    return "";
  }
}

export default defineConfig({
  dialect: "turso",
  // Combine owner schema files here. Add a later file, such as
  // "../ws-service/schema.ts", when that service owns Turso tables.
  schema: ["../api/src/db/schema.ts"],
  out: "./drizzle",
  dbCredentials: {
    url: readCredential("TURSO_DATABASE_URL"),
    authToken: readCredential("TURSO_AUTH_TOKEN"),
  },
});
