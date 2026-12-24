import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: ../.dev.vars, ../.dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "munjuttu-api",
		compatibilityDate: "2026-03-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		observability: {
			redactQueryString: true,
			logs: {
				enabled: true,
				headSamplingRate: 1,
				invocationLogs: true,
				persist: true,
			},
		},
		env: {
			APP_ENV: bindings.text("testing"),
			ALLOWED_ORIGINS: bindings.text("http://localhost:5173,http://127.0.0.1:5173,https://munjuttu-frontend.munjuttu.workers.dev"),
			// Local values come from api/.dev.vars (symlink to ../.dev.vars) under `cf dev`; deployed values are set as Worker secrets.
			CLERK_SECRET_KEY: bindings.secret(),
			TURSO_DATABASE_URL: bindings.secret(),
			TURSO_AUTH_TOKEN: bindings.secret(),
			UPSTASH_REDIS_REST_URL: bindings.secret(),
			UPSTASH_REDIS_REST_TOKEN: bindings.secret(),
			UPSTASH_BLOB_TOKEN: bindings.secret(),
			SENTRY_DSN: bindings.secret(),
		},
	},
});
