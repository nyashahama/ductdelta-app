# DuctDelta

A field-diagnosis copilot for commercial HVAC/R technicians. A tech identifies the
unit, describes the fault, and the app walks them through the diagnosis one step at a
time. Every step cites the OEM manual or a prior fix, and each job ends as a
structured fix record that is later labelled by whether the unit came back.

v2 is in progress on the `rewrite` branch. Start with [the design](design/README.md).

## Layout

- `cmd/` — binaries (`server` today; `worker` and `bench` arrive with their milestones)
- `internal/` — Go packages, one domain idea each (see [repo layout](design/repo-layout.md))
- `apps/mobile/` — the Expo field app
- `design/` — the design and decisions
- `scripts/` — development scripts

## Develop

Requirements are in [setup](design/setup.md). Then:

```sh
cp .env.example .env
just db-up          # local PostgreSQL 18 on a Unix socket
just dev            # server on :8080 (GET /healthz)
just check          # gofmt, vet, lint, tests, govulncheck
just mobile         # Expo dev server
just mobile-check   # mobile typecheck
```
