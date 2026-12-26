# DuctDelta

DuctDelta helps commercial HVAC/R crews diagnose faults and document visits.
The office imports or assigns work orders. Technicians check unit history,
look up manuals, request guidance and ask a lead for help. They record
completed work or leave a follow-up with an owner and a customer update date.
The office can export reports and compare them with the dispatch history.

v2 integrates on the `rewrite` branch. Read the [design](design/README.md),
[field pilot guide](ops/field-pilot.md), [backend acceptance record](ops/backend-acceptance.md)
and [mobile release checks](ops/mobile-acceptance.md).

## Layout

- `cmd/` — binaries (HTTP server, River worker and owner-only admin CLI)
- `internal/` — Go packages, one domain idea each (see [repo layout](design/repo-layout.md))
- [`apps/native/`](apps/native/README.md) — the SwiftUI and Jetpack Compose field apps
- `apps/mobile/` — the earlier Expo client and web acceptance build
- `design/` — the design and decisions
- `scripts/` — development scripts

## Develop

Requirements are in [setup](design/setup.md). Then:

```sh
just db-up          # print the two DSNs for the local Unix socket
cp .env.example .env
# Fill in DATABASE_URL and DATABASE_OWNER_URL from db-up and set AUTH_CODE_SECRET
# with openssl rand -hex 32. Use EMAIL_PROVIDER=log only for a local inbox.
set -a
. ./.env
set +a
just migrate
just dev            # server on :8080, with /healthz and /readyz
# In a second terminal, export the same .env, then:
METRICS_ADDR=127.0.0.1:9091 just worker
just check          # gofmt, vet, lint, tests, govulncheck
just native-check   # native host tests, Android debug build and lint
just native-live    # Swift and Kotlin field scenarios with the API and PostgreSQL 18
just native-ios-ui  # disposable iPhone simulator on macOS
just native-android-ui  # one disposable Android emulator
just mobile         # Expo dev server
just mobile-check   # mobile typecheck, lint and tests
just mobile-e2e     # synthetic field day in Chromium with the API and PostgreSQL 18
```
