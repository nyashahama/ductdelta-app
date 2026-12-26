# Repository layout

One Go module for the backend, plus the field clients and site under `apps/`. Packages are small,
named after a domain idea, and depend downward only (enforced by `depguard`).

```
ductdelta/
├── AGENTS.md                      engineering rules for v2
├── README.md                      what it is, how to run it
├── SECURITY.md                    how to report a vulnerability
├── go.mod / go.sum                module github.com/nyashahama/ductdelta-app; toolchain pinned
├── justfile                       every dev command
├── sqlc.yaml                      sqlc config (queries → internal/store/db)
├── .golangci.yml                  linters incl. depguard package rules, gosec
├── .env.example                   every env var, documented, no values
├── .github/
│   ├── workflows/ci.yml           Go checks, mobile checks, site checks, axe
│   ├── workflows/schema.yml       disposable PG 18 + pgvector schema checks, Redocly OpenAPI lint
│   └── dependabot.yml
│
├── design/                        these docs (+ spikes.md, baseline.md when written)
├── ops/restore-log.md             restore drill records
│
├── cmd/
│   ├── server/main.go             HTTP server
│   ├── worker/main.go             River workers
│   ├── admin/main.go              operator CLI (provision-tenant, offboarding; M2)
│   ├── bench/main.go              eval runner
│   └── spike/                     M0 only; deleted after the decision
│
├── internal/
│   ├── domain/                    pure types and rules: no I/O, no SQL, no HTTP
│   │   ├── ids.go                 TenantID, AssetID, JobID, SessionID … (distinct types)
│   │   ├── asset.go  job.go  session.go  fix.go  library.go
│   │   ├── step.go                StepCard, StepKind, Citation, Validate
│   │   ├── reading.go             Quantity, Unit, conversions, tolerance checks
│   │   ├── safety.go              hazard rules applied to step cards
│   │   └── *_test.go              table-driven tests beside each file
│   │
│   ├── store/                     the only package that runs SQL
│   │   ├── migrations/            0001_tenants.sql, 0002_library.sql … (goose, embedded)
│   │   ├── queries/               assets.sql, jobs.sql, sessions.sql … (sqlc input)
│   │   ├── db/                    sqlc output (generated, committed, never hand-edited)
│   │   ├── store.go               pool, WithTenantTx (sets app.tenant_id)
│   │   └── assets.go  jobs.go  sessions.go  library.go  fixes.go  users.go
│   │
│   ├── llm/                       wrapper over anthropic-sdk-go: models, fallbacks, cost logging
│   ├── providers/
│   │   ├── embed/                 Embedder interface + Voyage
│   │   ├── voice/                 Transcriber interface + Deepgram
│   │   ├── blob/                  BlobStore interface + S3/R2
│   │   └── email/                 Mailer interface + provider
│   ├── library/                   ingest.go render.go classify.go extract.go search.go
│   ├── brain/
│   │   ├── prompts/               system.md, identify_nameplate.md, classify_page.md … (go:embed)
│   │   ├── session.go             NextStep
│   │   ├── context.go             builds model input from session state
│   │   ├── tools.go               tool definitions and dispatch
│   │   ├── nameplate.go  draft.go  label.go
│   ├── app/                       use-case services: sessions.go jobs.go assets.go documents.go …
│   ├── auth/                      codes, tokens, policy table, middleware
│   ├── jobs/                      River job types and workers: ingest.go embed.go label.go sweep.go …
│   ├── web/
│   │   ├── router.go  errors.go  sse.go
│   │   ├── api/                   one file per resource: jobs.go assets.go sessions.go …
│   │   ├── pages/                 templ components for /app (I1) and /admin
│   │   └── static/                htmx.min.js, app.css
│   ├── config/                    typed config from env
│   └── testkit/                   test-only helpers
│       ├── pgcluster.go           disposable Unix-socket Postgres 18 cluster, roles, migrations
│       ├── fixtures.go            synthetic tenants, users, assets, documents
│       └── fakes/                 fake LLM, embedder, transcriber, blob store, mailer
│
├── evals/
│   ├── cases/                     *.yaml (synthetic/public only)
│   └── library/                   synthetic or public manuals for those cases
│
├── loadtest/                      k6 scripts for the targets in 03
│
├── apps/
│   ├── native/                    Native field apps
│   │   ├── ios/                   SwiftUI, FieldKit, XCTest and XcodeGen spec
│   │   ├── android/               Kotlin, Compose and Gradle wrapper
│   │   ├── checks/                Synthetic UI, database upgrade and API exercises
│   │   └── shared/                Unit catalog
│   ├── mobile/                    Earlier Expo app and shared artwork
│   │   ├── src/app/               expo-router screens (Expo convention: routes under src/app)
│   │   │   ├── (auth)/sign-in.tsx
│   │   │   ├── (tabs)/jobs.tsx  (tabs)/library.tsx  (tabs)/me.tsx
│   │   │   ├── job/[id].tsx  job/[id]/identify.tsx
│   │   │   └── session/[id].tsx   the step-card screen
│   │   ├── src/
│   │   │   ├── api/               typed client + zod schemas
│   │   │   ├── offline/           SQLite outbox, sync loop, page cache
│   │   │   ├── features/          step-card/ camera/ voice/ readings/ citations/
│   │   │   ├── ui/                design system: Button, Card, Sheet, tokens.ts
│   │   │   └── lib/
│   │   └── app.json  package.json  tsconfig.json
│   └── site/                      Astro marketing site and pilot inquiry form
│
└── scripts/
    ├── dev-db.sh                  start/stop a local Unix-socket Postgres 18 cluster
    ├── seed.sh                    synthetic tenant, users, one public manual
    └── restore-drill.sh           11 §Proving restores work
```

## Dependency direction

```
domain ← store ← library ← brain ← app ← web, jobs ← cmd/*
            ↑        ↑        ↑
           llm, providers ────┘          auth ← app, web
testkit: imported only from _test.go files and cmd/bench
```

- `domain` imports nothing internal.
- Only `store` runs SQL; only `llm` and `providers` call outside services, always
  behind interfaces, so tests use `testkit/fakes`.
- `web` and `jobs` call `app` services, never `store` directly.

## Naming conventions

- Packages: short, lowercase, one word, no `util`/`common`.
- Files: one domain noun per file (`jobs.go`); tests beside (`jobs_test.go`).
- Types: distinct ID types (`type JobID uuid.UUID`); never a bare `uuid.UUID` across
  a package boundary. Readings are `Quantity{Value, Unit}`, never a bare `float64`.
- Errors: sentinel errors in `domain` (`ErrNotFound`, `ErrInvalidTransition`,
  `ErrVersionMismatch`), wrapped with `%w`, mapped to HTTP in `web/errors.go`.
- Context: `ctx context.Context` first in every function that does I/O.
- Migrations: `NNNN_short_description.sql`, forward-only.
- River jobs: `snake_case` kinds (`ingest_document`, `embed_page`, `label_outcomes`).
- API JSON: `snake_case`; timestamps RFC 3339 UTC.
- Prompts: Markdown in `internal/brain/prompts/`, embedded with `go:embed`, reviewed
  like code.
- The native apps keep navigation in `FieldModel`. Pair contract changes and
  tests across Swift and Kotlin. The earlier client uses Expo Router in `src/app/`.
- Branches: `v2/<topic>` off `rewrite`.

## Commands (justfile)

```
just db-up / db-down     local Postgres 18 cluster (scripts/dev-db.sh)
just migrate             goose up as the owner role
just gen                 sqlc generate && templ generate
just dev                 server + worker with reload (air)
just check               gofmt check, go vet, golangci-lint, go test ./..., govulncheck
just bench [--cases p]   run the eval benchmark
just native-check        Swift and Android tests, Android assemble and lint
just native-live         native clients against a disposable API and database
just native-ios-ui       XCUITest on a disposable simulator
just native-android-ui   Android walkthrough on a disposable emulator
just mobile              expo start (apps/mobile)
just mobile-check        pnpm typecheck && pnpm lint
just site                Astro marketing site dev server (apps/site)
just site-check          marketing site tests and production build
just seed                load synthetic data
just loadtest            k6 against staging
just restore-drill       scripts/restore-drill.sh
```
