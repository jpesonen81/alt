# GitHub Actions agent instructions

This file applies to workflows and scripts in `.github/`. Repo-wide deployment status is in [`../AGENTS.md`](../AGENTS.md), the operator reference is [`../CI.md`](../CI.md), and [`README.md`](./README.md) is the compact workflow and smoke-test guide.

## Working rules

- GitHub Actions is the only deploy controller. Pushes and manual workflow runs deploy only from `master`; preserve the `testing` environment authorization checks.
- Use `.github/scripts/changed-code.sh` path filters so unrelated component, test-only, and Markdown-only changes do not trigger deploys. API changes include the Turso migrator inputs; gateway changes include its deployable files.
- Keep deploy credentials only as `testing` environment secrets and public frontend build settings as repository variables. Never copy `.dev.vars` into GitHub or print secret values.
- The API job installs Turso dependencies, tests the API, applies pending Turso migrations, and then runs `cf deploy`. The frontend job builds and deploys `dist/` with `cf`.
- The gateway job runs Go tests, builds and pushes the `linux/amd64` image digest to Docker Hub, deploys it to Render, and checks `/healthz`. Render auto-deploy and Cloudflare Workers Builds stay off.
- Update `CI.md` and the root guide when workflow triggers, path filters, credentials, or deployment behavior change.
