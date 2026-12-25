# Future-design agent instructions

This file applies only to the exploratory documents in `future/`. It does not make those documents the current implementation specification.

Start with [`README.md`](./README.md), the future design index. Repo-wide status remains in [`../AGENTS.md`](../AGENTS.md), and current behavior is specified by the relevant service README.

## Working rules

- Keep exploratory proposals, closed decisions, and current implementation status distinct. Do not present an invited, deferred, or future phase as already implemented.
- Preserve the vocabulary: **query** means WebSocket-only live 1:1 communication, and **memo** means a persisted note. The current Chat POC is not the future query implementation.
- Link new design documents from the future index and update the current-baseline section when the implemented architecture changes.
- Do not turn exploratory database-reset or backfill assumptions into instructions for live data. Schema changes follow [`../turso/AGENTS.md`](../turso/AGENTS.md) and require the documented operator checks.
- Keep owner IDs, credentials, and other secrets out of design examples. Privacy and anonymity claims must acknowledge metadata, logs, timing, and operational correlation limits.
- When a future idea is implemented, update the owning service guide and README as well as the root status.
