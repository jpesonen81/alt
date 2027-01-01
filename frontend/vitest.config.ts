import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import solid from "@solidjs/vite-plugin";

const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [solid()],
  resolve: {
    conditions: ["browser", "development"],
    alias: {
      "@solidjs/web": resolve(root, "node_modules/@solidjs/web/dist/web.js"),
    },
  },
  ssr: {
    resolve: {
      conditions: ["browser", "development"],
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.{ts,tsx}"],
    server: {
      deps: {
        inline: [
          "@solidjs/web",
          "@solid-primitives/connectivity",
          "@solid-primitives/event-listener",
          "@solid-primitives/upload",
          "@solid-primitives/websocket",
        ],
      },
    },
  },
});
