# 05 Architecture and technology

## Components

```
 ┌──────────────┐  HTTPS JSON + SSE   ┌───────────────────────────────┐
 │ Mobile app   │ ──────────────────▶ │ server (cmd/server)            │
 │ Swift/Kotlin │ ◀────────────────── │  /v1 API · /admin (templ+htmx) │
 │ SQLite outbox│                     │  runs the brain for live steps │
 └──────────────┘   phone browser ──▶ └──────┬────────────┬───────────┘
                    (I1 web pages)           │ pgx        │ presigned URLs
                              ┌──────────────▼───┐   ┌────▼──────────┐
                              │ PostgreSQL 18     │   │ Object store  │
                              │ pgvector · River  │   │ (R2 / MinIO)  │
                              │ LISTEN/NOTIFY     │   └────▲──────────┘
                              └──────────────▲───┘        │
                              ┌──────────────┴────────────┴──┐
                              │ worker (cmd/worker)           │
                              │ River jobs: ingest, embed,    │
                              │ transcribe, label, sweep      │
                              └──────────────┬────────────────┘
                                             │ HTTPS
                       Claude API · Voyage · Deepgram · email provider
```

| Component | Owns | Communicates by | Deploys / scales |
|---|---|---|---|
| server | HTTP API, auth, back-office pages, live step generation, SSE streams | HTTP in; Postgres; providers out | Stateless; horizontal; same image as worker |
| worker | Everything slow or retryable | River jobs in Postgres | Separately; scaled by queue depth |
| PostgreSQL 18 | All records, vectors, the job queue, cross-instance notifications | SQL, LISTEN/NOTIFY | Managed, single primary + PITR |
| Object store | PDFs, page images, photos, audio | S3 API, presigned URLs | Managed |
| Mobile app | Capture, offline outbox, page cache | HTTPS/SSE to server; direct PUT to object store | App Store and Google Play |
| Marketing site (`apps/site`) | Public landing pages and pilot inquiry form (Astro) | Static HTML/CSS + Resend for pilot inquiries | Decoupled static/edge deploy; no DB access |
| bench | Eval runs | Calls the brain packages directly | Run on demand, never deployed |

The pilot form and receipt give the same reply target as the support email
(one business day). A call requires mutual confirmation. An unchanged request
reuses the exact message and delivery key on retry. A corrected request has a
new key. A delivery error keeps the form editable.

**Live step flow:** the tech's answer is appended with a fencing token (`pending_step_attempt`,
07 T1); the server runs the brain (Claude calls happen outside any DB transaction, renewing
the lease every 20 s); progress and thin card notices (`{type: "card", seq}`, avoiding
Postgres's 8 KB `NOTIFY` limit) are published on `NOTIFY session_<id>`; whichever server
instance holds the client's SSE connection executes `LISTEN` before replaying missed rows
and forwards live events. A client that reconnects to another instance resumes with
`Last-Event-ID`.

**Background flow:** handlers enqueue River jobs in the same transaction as the record
that needs them (e.g. the document row and its `ingest_document` job), so work is
never lost or orphaned.

## Decision records

Expensive-to-reverse choices. New ones are appended with a date.

| ADR | Decision | Alternatives | Why | Reversal cost |
|---|---|---|---|---|
| 1 | Modular monolith: one Go module, two commands (server, worker) | Microservices; serverless functions | One developer; one deploy; package boundaries enforced by lint | M |
| 2 | Go for the backend | Rust (v1), TypeScript/Node, Python | Official Anthropic Go SDK; simple concurrency for streaming and workers; fast builds; workload is I/O bound | H |
| 3 | PostgreSQL 18 for records, vectors and queue | Separate vector DB; Redis/SQS | One stateful system; transactional enqueue; pgvector is enough at the design point | M |
| 4 | River for background jobs | Own queue table; Temporal | Retries, leases, unique jobs, periodic jobs and a UI, already on Postgres | L |
| 5 | Server-rendered back office and I1 pages (templ + htmx) | React SPA | No second frontend stack; works in phone browsers | M |
| 6 | Expo (React Native) for the field app | Native Swift/Kotlin; Flutter; PWA only | Camera, audio, SQLite and background tasks on both platforms from one TypeScript codebase; PWAs are weak at offline audio/camera on iOS | H |
| 7 | Hosted Claude through the official SDK, wrapped in `internal/llm` | Self-hosted models; a multi-provider abstraction | Best vision and long-document quality; a thin wrapper keeps a future switch contained | M |
| 8 | Retrieval over pages plus page images (provisional) | Whole manual in context | Decided by spike S1 | M |
| 9 | Email-code sign-in built in | Passwords; Clerk/Auth0 | No passwords to manage; techs have email; few moving parts | L |
| 10 | Append-only session events, derived state cached | Mutable session rows | Audit trail, correction without loss, the dataset itself, replay for evals | H |
| 11 | Client-generated UUIDv7 IDs for every created record | Server IDs | Offline creation and idempotent retries | H |
| 12 | Fencing tokens (`pending_step_attempt`) + thin `NOTIFY` envelopes for step streaming | Payload-in-NOTIFY; unfenced seq leases | Prevents duplicate step cards across lease recovery and avoids Postgres's 8 KB `NOTIFY` limit | M |
| 13 | Static Astro marketing site (`apps/site`) decoupled from the Go backend | Serving marketing pages from `cmd/server` | Zero coupling to application database or deploys; fast static edge delivery | L |
| 14 | Single dedicated `LISTEN` multiplexer connection per server instance (`18-runtime.md`) | One Postgres connection per SSE client; Redis Pub/Sub | Supports 300+ concurrent SSE streams with 1 DB connection per server and zero extra infrastructure | L |
| 15 | Per-instance token-bucket API rate limiting + PostgreSQL-backed auth rate limits (`16-web.md`) | Redis rate limiter | Zero external dependency; strict cross-instance cap on sign-in codes where abuse risk sits | L |
| 16 | 2026-12-26 · SwiftUI on iPhone and Kotlin with Jetpack Compose on Android for the native field clients | Continue shipping one Expo application | Platform ownership of camera and audio lifecycles, secure storage, accessibility and navigation. Keep ADR 6 for the previous client and web harness during migration. Both clients use the same API. See [mobile design](17-mobile.md). | H |

## Technology

| Concern | Choice | Licence |
|---|---|---|
| Language | Go 1.26 (toolchain pinned in `go.mod`, currently go1.26.12) | BSD-3 |
| HTTP routing | `net/http` ServeMux (method and path patterns); chi only if middleware needs outgrow it | stdlib |
| Postgres driver | pgx v5 + pgxpool | MIT |
| Queries | sqlc (generates type-safe Go from SQL) | MIT |
| Migrations | goose (SQL files, embedded) | MIT |
| Queue | River | MPL-2.0 |
| HTML | templ + htmx | MIT / BSD-0 |
| LLM | anthropic-sdk-go (official) | MIT |
| PDF | go-pdfium (PDFium) | MIT / BSD-3 + Apache-2.0 |
| Object storage | aws-sdk-go-v2 (S3 API) | Apache-2.0 |
| Embeddings | Voyage HTTP API via `net/http` (no SDK needed) | — |
| Speech | Deepgram HTTP API via `net/http` | — |
| Logging | `log/slog` (JSON in production) | stdlib |
| IDs | google/uuid (`NewV7`) | BSD-3 |
| Lint | golangci-lint (incl. staticcheck, govet, depguard for package rules) | GPL-3 tool, not shipped |
| Native mobile | SwiftUI, Foundation, Security, AndroidX, Jetpack Compose, Kotlin coroutines and SQLite migration readers | Platform SDKs and open source |
| Earlier mobile client | Expo SDK, expo-router, expo-camera, expo-audio, expo-sqlite, TanStack Query, zod | MIT |
| Local object store | MinIO | AGPL-3, local development only, never shipped |

Dependency policy: add one only for a concrete capability; prefer the standard
library; Dependabot weekly; `govulncheck` and `pnpm audit` in CI.

## Operating environment

| Environment | Where | Purpose |
|---|---|---|
| Local | Developer machine: Unix-socket Postgres 18 cluster, MinIO, fakes or real providers | Development, bench |
| Test | Disposable Unix-socket clusters created per test package by `internal/testkit` | Automated tests; never another database |
| Staging | Same host as production, separate app, database and bucket; synthetic data only | Pre-release checks, restore drills |
| Production | One container image carrying `cmd/server`, `cmd/worker` and `cmd/admin` binaries on a container host (Fly.io or similar) in the region nearest the pilot; managed PostgreSQL 18 with pgvector and PITR (provider confirmed in M13: must support PG 18 + pgvector); Cloudflare R2; Xcode and Gradle for native builds; decoupled deploy for `apps/site` | Pilot |

**Who operates it:** the product owner, with alerts to their phone (11). Managed
services are chosen to keep operations work under ~2 hours a week.

**Rough pilot cost (before usage):** container host $20–50, managed Postgres $30–70,
R2 and email under $10, Apple developer $99/year. LLM, embedding and speech costs are
usage-based (targets in 03).
