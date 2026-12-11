# Setup

Everything you need before and during the build. The milestone plan is in
[04-feasibility.md](04-feasibility.md).

## 1. Decisions only you can make

- Budget ceiling and target dates (01 §Constraints).
- The first OEM family (depends on which manuals you can get).
- The pilot contractor, and which FSM platform they use.
- Hosting region (nearest the pilot) and the managed Postgres provider (must offer
  PostgreSQL 18 + pgvector + PITR).

## 2. Accounts and keys

| Service | Used for | Env var | Needed by |
|---|---|---|---|
| Anthropic Console | Claude API | `ANTHROPIC_API_KEY` (or `ant auth login` locally) | M0 |
| Voyage AI | Page embeddings | `VOYAGE_API_KEY` | M0/M3 |
| Deepgram | Speech-to-text | `DEEPGRAM_API_KEY` | M0 (S3 spike), M10 |
| Email provider (Resend, Postmark or SES) | Sign-in codes, invites | `EMAIL_API_KEY`, `EMAIL_FROM` | M2 |
| App auth secret (generated 32-byte key) | HMAC-SHA256 for 6-digit sign-in codes and web CSRF tokens | `AUTH_CODE_SECRET` | M2 |
| Marketing site email (Resend) | Pilot inquiries on `apps/site` | `DUCTDELTA_RESEND_API_KEY`, `DUCTDELTA_RESEND_FROM`, `DUCTDELTA_EMAIL_REPLY_TO` | Done (`v2/marketing-site`) |
| Cloudflare R2 (or S3) | Object storage; second account/bucket for backups | `BLOB_ENDPOINT`, `BLOB_BUCKET`, `BLOB_ACCESS_KEY`, `BLOB_SECRET_KEY` | M3 (staging) |
| Container host (Fly.io or similar) | Staging, production | — | M7 |
| Managed PostgreSQL 18 | Staging, production | `DATABASE_URL`, `DATABASE_OWNER_URL` | M7 |
| Uptime monitor | External checks, phone alerts | — | M13 |
| Expo (EAS) | Mobile builds and updates | `EXPO_TOKEN` (CI) | M9 |
| Apple Developer ($99/yr), Google Play ($25) | TestFlight / internal testing | — | before pilot |

Put every variable in `.env.example` with a comment and no value. Real values go in
`.env` (gitignored) and the host's secret store.

## 3. Local tools

- Go 1.26 — `go.mod` pins the toolchain, and `go` downloads it automatically
- PostgreSQL 18 server binaries (`initdb`, `pg_ctl`, `postgres`) and **pgvector** built for 18 (on Ubuntu: `postgresql-18` and `postgresql-18-pgvector`); search projection and its backfill run only on the certified pgvector releases 0.8.1 and 0.8.7, so if the package has moved on (it ships 1.0.0 from December 2026) build 0.8.7 as `scripts/install-postgres-ci.sh` does
- `sqlc` v1.31.1 and `golangci-lint` v1.64.8. The admin binary embeds goose; `just gen` pins templ v0.3.1118 (`govulncheck` runs via `go tool`, pinned in `go.mod`)
- `just`
- The worker embeds the PDFium WebAssembly module from the pinned Go dependency
- MinIO (local object storage only)
- k6 (load tests)
- Node 24 LTS + pnpm 11; Expo Go on your phone (a development build later, for audio)

## 4. Data to gather (keep it out of the repo)

- 3–5 real service manuals for one OEM family: service, installation, wiring,
  controls, parts list.
- 20 past jobs on those units with symptom, readings, real cause, part used, and
  whether it came back (spike S1 and the private bench).
- 30 nameplate photos, including weathered ones (spike S2).
- 20 short voice recordings next to running equipment (spike S3).
- One synthetic or public manual for `evals/library/`.
- Baseline numbers from 01 §Baseline (FSM export, ride-alongs, interviews).

## 5. Repo housekeeping (steps 1–4 done in `v2/scaffold`; step 5 is yours)

1. Delete v1: `src/ frontend/ migrations/ tests/ deploy/ artifacts/ scripts/ target/
   Dockerfile Cargo.toml Cargo.lock` and the old `docs/`.
2. Rewrite `AGENTS.md` for v2:
   - point at `design/` as the product contract;
   - Go: follow Effective Go and the Google Go Style Guide; stable Go; distinct types for domain values;
   - keep: PostgreSQL 18; disposable Unix-socket-only test clusters with synthetic,
     non-owner runtime roles; never point tests at another database; failing test
     first; small commits; no customer records or credentials in the repo;
   - checks: `just check` (gofmt, go vet, golangci-lint, go test, govulncheck),
     `just mobile-check` for app changes, `just bench` for prompt or retrieval changes;
   - drop the v1 review items.
3. Rewrite `README.md` (one paragraph + `just` commands).
4. Scaffold the tree in [repo-layout.md](repo-layout.md): `go.mod`, empty packages,
   `cmd/*/main.go`, `justfile`, `sqlc.yaml`, `.golangci.yml`, `.env.example`,
   `scripts/dev-db.sh`, CI workflow, `pnpm create expo-app apps/mobile`.
5. Turn on branch protection for `main` and `rewrite` (PR required, CI must pass).
