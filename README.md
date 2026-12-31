# DuctDelta

DuctDelta guides commercial HVAC/R technicians through fault diagnosis, one check at a time.
Technicians can consult equipment manuals, record readings offline and ask a lead for help when the evidence runs out.
The office can see what was fixed, who owns any follow-up and when the customer should hear back.

## Start here

- [Product context](design/01-context.md) explains who uses DuctDelta and where it fits alongside dispatch software.
- [Product and safety rules](design/07-rules.md) define when guidance must stop and how interrupted work resumes.
- [Repository layout](design/repo-layout.md) maps packages, dependency boundaries and development commands.

The Go server and River workers share a domain layer that performs no I/O.
The store package handles SQL against PostgreSQL 18 with pgvector, while the
LLM and provider packages isolate external calls. Before a technician sees
a proposed diagnostic step, the server checks its structure, supporting
evidence and safety rules. Guidance pauses when the evidence is insufficient.

For pilot scope and verification, see the [field pilot guide](ops/field-pilot.md),
[backend acceptance record](ops/backend-acceptance.md) and [mobile release checks](ops/mobile-acceptance.md).

## Layout

- `cmd/` — binaries (HTTP server, River worker and owner-only admin CLI)
- `internal/` — Go packages, one domain idea each (see [repo layout](design/repo-layout.md))
- [`apps/native/`](apps/native/README.md) — the SwiftUI and Jetpack Compose field apps
- `apps/site/` — public site and privacy notice
- [`design/`](design/README.md) — active contracts and background specifications
- `scripts/` — development scripts

## Develop

Follow the [setup guide](design/setup.md). Branch from `main` as `v2/<topic>` and open PRs against `main`.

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
just site-check     # site tests, production build and local privacy check
just site-privacy-check  # verify the public privacy notice before a native release
```
