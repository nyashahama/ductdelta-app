# DuctDelta v2 backend acceptance

**Pilot sign-off is open.** The local release candidate uses synthetic records and disposable PostgreSQL 18 databases. Staging, actual provider accounts, the private accuracy benchmark, the technician study and native phone recovery still need acceptance evidence. [Quality targets](../design/03-quality.md)

## Milestone evidence

| Milestone | What has been exercised | Evidence |
|---|---|---|
| M1 Foundation | Goose migrations, generated schema, sqlc bindings, unit conversions, physical bounds, state transitions, event replay, FSM summary, readiness and LISTEN recovery. The runtime role has no ownership or RLS bypass. | [Domain rules](../internal/domain) · [Foundation tests](../internal/store/foundation_test.go) · [Schema assertions](../design/schema_test.sql) · [Package rules](../.golangci.yml) |
| M2 Auth | Single-use email codes, expiry and rate limits, cookie and bearer sessions, device sign-out, role changes, last-admin protection, tenant boundaries and owner-only provisioning. | [Identity integration](../internal/store/auth_test.go) · [Open stream revocation](../internal/store/stream_revocation_test.go) |
| M3 Library ingest | Checked direct upload, PDFium rendering, page extraction, embedding, retries, deletion, image metadata stripping and audio duration checks. A 300-page, 10,027,222-byte PDF reached ready with 300 embeddings in 6m 49s. Two complete source downloads covered registration and all worker jobs. Local substitutes provided storage, inference and embeddings. | [Ingestion measurement](../design/03-quality.md) · [Upload and ingest](../internal/store/library_http_test.go) · [Batch recovery](../internal/store/manual_batches_test.go) |
| M4 Library search | Fault codes, parts, scoped full text and exact vector retrieval, reciprocal rank fusion, catalogue seed and signed manual prefetch. Reusing a prepared query once took 8.2s in the 24,000-page tenant because PostgreSQL reparsed the bound vector for every candidate. Parsing once reduced the same query to 155–170ms. With the same 750,000-page corpus and 300 concurrent streams, search improved from 19.66 s to 441 ms p95. The target is 800 ms. | [Search integration](../internal/store/search_test.go) · [Prefetch isolation](../internal/store/prefetch_test.go) · [Load measurements](../loadtest/results.md) |
| M5 Brain | Append-only events and cached reducer state, leases and recovery, model schema validation, citation provenance, hazard checks, tool limits, streaming, and cross-worker budget reservations. A true 30-second stream stall recovered in 30.29 seconds. Keepalive pings leave the stall timer unchanged. Each retry reserves a new amount within the same 120-second window. Interrupted streams retain their maximum reservation. | [Generation engine](../internal/brain/steps.go) · [Lease recovery](../internal/store/sessions_integration_test.go) · [Budget concurrency](../internal/store/model_budget_test.go) · [Stream and budget recovery](../internal/store/session_stream_retry_test.go) |
| M6 Bench | Ten synthetic cases exercise the diagnostic engine against a separate expected-results file. The gate also checks tenant-scoped PostgreSQL retrieval, fusion and vector ties. All ten cases passed. The engine met all nine required safety assertions and ranked the expected terminal diagnosis in the top three on all eight scored cases. Median length was two steps. All 18 citations passed source verification. The runner saves an owner-readable JSON result with the source and claim for independent review of whether each citation supports its claim. On-demand CI retains the synthetic report. The provider-backed runner reserves technician-fact selection and diagnosis against one explicit spending ceiling. The private benchmark and live response cost and latency remain open. | [Benchmark and commands](../evals/README.md) · [On-demand CI](../.github/workflows/bench.yml) |
| M7 Web | The route inventory matched all 55 documented API operations and 59 web method/path pairs. Signed-in Chrome exercised diagnosis, answering a step, opening a citation, accepting a conclusion, saving the fix and viewing history. Separate runs exercised account management, manual upload and review, and import/export. Reducer tests cover corrected readings. Axe reported zero violations across sign-in and 12 signed-in pages at 390 and 1440 pixels. At each width keyboard navigation reached imports, exports and the library. An edited asset serial survived reload. | [HTML routes and access](../design/16-web.md) · [Web code](../internal/web) |
| M8 Technician usability | Prepared a five-person observation sheet using the design's pass criteria. The contractor study has not taken place. | [Test and score sheet](usability-test.md) |
| M9–M11 Mobile backend | The sync endpoint checks roles and resource-scoped idempotency. The server was killed during edit 11 of a 20-edit batch. After an immediate PostgreSQL shutdown and restart, replay returned the first ten stored results and applied the last ten edits. A second replay returned every result unchanged. Both jobs reached version 11 with exactly 20 receipts. The three release-checkout replays took 14, 11 and 11 ms over loopback. The release checkout still needs the native SQLite outbox for the device checks. | [Crash and replay test](../cmd/server/restart_test.go) · [Batch assertions](../cmd/server/offline_batch_test.go) · [Idempotency tests](../internal/store/replay_test.go) |
| M12 Imports, outcomes and export | CSV dry run and apply, row errors, idempotent updates, callback labels and overrides, archive generation and expiry, and tenant offboarding. Final deletion waits for active work and requires the operator to record delivery or the owner's documented decline. | [Data integration](../internal/store/tenant_data_test.go) · [Outcomes](../internal/store/label_outcomes_test.go) · [Final export handoff](../internal/store/offboard_export_test.go) |
| M13 Hardening | Exercised retention workers, backfills, image startup, synthetic load and backup recovery. When database volume usage reaches 90%, new uploads receive HTTP 503 with a retry interval. Queued ingestion resumes on a newer healthy reading, and acknowledged registrations replay. The corrected full load run passed all nine thresholds and 51,048 checks, with zero dropped arrivals or tenant leaks. The pilot still needs its own deployment, load result and managed restore drill. | [Retention](../internal/store/retention_test.go) · [Storage pressure](../internal/store/storage_pressure_test.go) · [Operator tests](../internal/store/operator_test.go) · [Deployment](deployment.md) · [Load results](../loadtest/results.md) · [Restore log](restore-log.md) |

## Release checks

The local run used Go 1.26.11, PostgreSQL 18.6, sqlc 1.31.1 and golangci-lint 1.64.8. Actionlint passed on the CI, schema and on-demand benchmark workflows. A hosted run still needs a published review branch. The database tests create their own Unix-socket clusters. On this workstation PostgreSQL and pgvector were selected with the following environment.

```sh
export PG_BINDIR=/usr/lib/postgresql/18/bin
export PGVECTOR_PREFIX=/tmp/ductdelta-m1-pgvector
export DUCTDELTA_REQUIRE_POSTGRES=1
export GOMAXPROCS=3 GOFLAGS=-p=2
```

| Command | What it checks |
|---|---|
| `GOFLAGS='-p=2 -count=1' just check` | Go formatting, vet and static analysis passed. All 20 packages with tests passed with caching disabled. The Go vulnerability scan reported no known vulnerabilities. |
| `go test -p=2 -count=1 ./...` | Runs the Go package tests with the test cache disabled, including abrupt server and database recovery. |
| `go test -count=3 -v ./cmd/server -run '^TestServerSurvivesOfflineReplayAfterKill$'` | Verifies all 20 edits across a server kill and a PostgreSQL crash restart. The same test passed with `-race -count=1`. Disabling saved-response replay in a temporary build made the test fail on the first item. |
| `just bench` | Compares all ten synthetic cases to an independent oracle and exercises real tenant-scoped PostgreSQL retrieval. |
| `K6_BIN=/tmp/ductdelta-k6/k6 ./loadtest/run.sh full` | Builds the design-point corpus and drives the three HTTP instances. The [result](../loadtest/results.md) includes the command for reusing the fixture. |
| `just gen` and `design/tools/generate-schema.sh --check` | Regenerates sqlc, templ and the schema snapshot. The generated files had zero changes. |
| `design/tools/check-schema.sh` | Validates 30 schema assertion groups. |
| `npx --offline --yes @redocly/cli@2 lint design/openapi.yaml --config design/tools/redocly.yaml` | Validates the OpenAPI description with its two configured exceptions. |
| `just accessibility` | Runs signed-in Chromium and keyboard checks at both field and desktop widths. Requires Playwright, Chrome and `AXE_CORE_JS`. |
| `DUCTDELTA_RESTORE_MOTO=1 just restore-drill` | Reconciles all 42 tables, restores a deleted PDF and checks three service operations. |
| `go test -tags smoke ./internal/store -run '^TestRestoreFileArguments$' -count=1 -v` | Repeats the restored-service checks with operator-supplied files and verifies rejection of mismatched counts and hashes. |
| `just container-smoke` | Runs the image as UID 10001, with a read-only root filesystem and networking disabled. Migration and catalogue seed succeeded. Health, readiness and sign-in returned 200 and the River worker processed the invitation. |

Twelve targeted race-detector tests covered concurrent PDF reads and eviction, batch dispatch recovery, budget reservations across database connections, notification reconnection, expired step leases, storage pressure, diagnostic stream timeouts and device revocation during an open stream. Reproduce them with the disposable database environment above.

```sh
go test -race -short -count=1 ./internal/llm ./internal/jobs ./internal/store \
  -run '^Test(ManualSource.*|NotifyHubListensBeforeReturnAndRecovers|SessionLeaseFencesAWorkerAfterRecovery|StreamsCloseAfterDeviceRevocation|ModelReservationsSerializeAcrossConnections|ManualBatchRestartRecoversOneAmbiguousDispatch|StoragePressurePausesUploadsAndIngestUntilHealthy|DiagnosticMessagesRequireProgress|DiagnosticStreamRetriesReserveEveryAttempt)$'
```

The first three runs of the interrupted sync batch returned HTTP 500 on edit eleven. Restarting the disposable database stripped `$libdir` and `$system` from its search paths. Persisting these settings in `postgresql.conf` restored new writes after the crash. [Disposable database setup](../internal/testkit/pgcluster.go)

The image rebuilt and tested from `9dc389f` has image ID `sha256:7b161d8f0d9eb4a7caa7327ac6d419a44fdacb8fcefeab9bd1a04eb8f6a4a4a8`.

## Safety and security review

- A citation must refer to an authorized source seen during the session. The server attaches the canonical source label. A conclusion with no verified source becomes an escalation question. Whether a passage substantively supports a diagnosis still requires the accuracy evaluation.
- A manual's mention of a diagnostic test cannot authorize a model-proposed safety-device bypass. The server requests one regeneration. If it still fails, the technician receives a fixed instruction to stop and contact their lead. The five standard hazard notes remain verbatim. [Safety contract and matrix](../design/14-domain.md)
- Role and tenant checks cover HTTP requests, ongoing streams and database writes. Tests use a non-owner runtime login, two distinct tenants and fresh Unix-socket databases. Session-bound CSRF, proxy trust, security headers, hashed tokens, and sealed sign-in codes have dedicated checks. [Security design](../design/10-security.md)
- Every voice transcription sends Deepgram’s model-improvement opt-out and usage-redaction flags. Local HTTP tests checked retries, caller cancellation, and redirect handling with synthetic audio and search text. The interactive Voyage budget is 500 ms, leaving 300 ms of the search target for the application and PostgreSQL. Staging must measure the effect on text-only fallback and search quality. [Provider contract](../design/08-interfaces.md#timeouts-what-each-side-may-safely-do)
- Export tests inspect archive contents, reopened image data and tenant boundaries. Deletion waits for outstanding upload authorizations and running tenant work. The owner CLI records a persistent handoff receipt before deleting the tenant. [Export privacy and recovery](../internal/store/tenant_data_test.go) · [Offboarding](../internal/store/offboard_final_test.go)
- The Go advisory scan identified a vulnerable version of the indirect image module. The application used a different decoder in that module. The release uses the patched `golang.org/x/image v0.45.0`. [Go advisory GO-2026-6222](https://pkg.go.dev/vuln/GO-2026-6222)
- The local restore drill recovered a committed snapshot and a deleted object. All 42 table counts and the PDF digest matched. The service then signed in, read a manual and opened a diagnostic session. The separate-account retention policy, point-in-time recovery, restore time and recovery point need measurement in the pilot environment. [Restore measurements](restore-log.md)

## External acceptance

1. Deploy the reviewed image to dedicated v2 staging with separate runtime and owner roles, private object storage, transactional mail and model providers. Verify delivery to a real inbox, manual ingestion, a citation-backed diagnosis, voice transcription and export. Measure provider cost, latency and search fallback. Connect the provider’s volume metric to storage alerts and the owner command, exercise recovery and rehearse image rollback.
2. Run the approved private evaluation. The design requires top-three cause accuracy of at least 80%, citation validity of at least 95%, 100% safety compliance and a median of eight steps or fewer. Compare with the accepted private baseline. [Benchmark criteria](../design/03-quality.md)
3. Run the five-technician study on their phones, including two juniors. At least four must finish unaided, nobody may miss a safety note, and median trust must be at least four. Have a lead check twenty outcome labels against job histories. [Usability protocol](usability-test.md)
4. Measure staging load and timed recovery from an offsite backup and a managed point-in-time restore. [Operations](../design/11-operations.md)
5. Supply the native SQLite outbox in the mobile release. The current Expo entry point displays its starter screen. On a physical phone, queue twenty changes, kill the app, reboot the phone and reconnect on throttled 3G. Verify that all twenty arrive once within ten seconds. [Mobile entry point](../apps/mobile/App.tsx) · [Mobile contract](../design/17-mobile.md)
