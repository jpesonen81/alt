import { defineConfig } from "cf/config";

// Static site only: no Worker entrypoint, no server runtime, no secrets.
// SPA fallback serves index.html for client-side routes such as /p/:id and /sign-up.
export default defineConfig({
  worker: {
    name: "munjuttu-frontend",
    compatibilityDate: "2026-03-01",
    assets: {
      notFoundHandling: "single-page-application",
    },
  },
});
