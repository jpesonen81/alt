# GitHub Actions

GitHub Actions builds and deploys the testing stack. Pushes and manual runs deploy only from `master`; other manual branches are rejected before deploy credentials are used.

## Smoke test

1. Run `BEFORE_SHA=HEAD~1 GITHUB_SHA=HEAD bash .github/scripts/changed-code.sh frontend`. Markdown-only and test-only changes should print `false`; UI or build-input changes should print `true`.
2. On a push to `master`, confirm only components with deployable changes run. A manual `workflow_dispatch` rebuilds every component and is allowed only from `master`.
3. After a gateway change, wait for `build-ws-service` and check `https://munjuttu-ws.onrender.com/healthz` returns `ok`.
4. After an API change, confirm Turso migrations run before `cf deploy`; after a frontend change, confirm the static build deploys.

Never copy `.dev.vars` into GitHub or print secrets. See [`../CI.md`](../CI.md) for credentials and [`workflows/deploy.yaml`](./workflows/deploy.yaml) for the workflow.
