# DuctDelta v2 design

DuctDelta supports commercial HVAC/R service visits from dispatch to review.
Technicians can consult a manual, request guided checks or document their
own findings. If a recommendation lacks support, guidance pauses. A technician
can ask a named lead and record who owns the next action. Confirmed repairs
separate the work and service check from any later callback decision.
See the [field pilot guide](../ops/field-pilot.md) for the file exchange
and acceptance checks.

## Active contracts

Use these four sources of truth when reviewing a change. Update only the
contracts it affects in the same pull request as the implementation.

| If the change affects | Check or update |
|---|---|
| HTTP routes, payloads or responses | [openapi.yaml](openapi.yaml) |
| PostgreSQL tables, constraints or access policies | [schema.sql](schema.sql), generated from migrations |
| Product behaviour, safety limits or recovery | [07-rules.md](07-rules.md) |
| Package boundaries, dependencies or development commands | [repo-layout.md](repo-layout.md) |

The other chapters and supporting notes explain use cases, decisions and
implementation details. Read the relevant ones for context. Update them
when a decision or procedure changes. There is no chapter-by-chapter
review requirement for routine changes.

### Verification

Machine-checked parts:

| Artifact | Check |
|---|---|
| [schema.sql](schema.sql) | Regenerated from the migrations and applied to disposable PostgreSQL 18 with pgvector. [schema_test.sql](schema_test.sql) checks the resulting database (`design/tools/check-schema.sh`, CI workflow `schema`) |
| [openapi.yaml](openapi.yaml) | Linted with Redocly (`design/tools/redocly.yaml`, CI workflow `schema`) |

## Background and planning

### Open inputs (need the real world, not more design)

These do not block implementation of M1–M7; each has an owner and a slot in the plan.

| Input | Where it lands | Owner | When |
|---|---|---|---|
| Baseline numbers (time to diagnosis, first-time fix, callbacks, wrong parts) | 01 §Baseline → `baseline.md` | Product owner | M0 |
| Spike results S1–S4 and the go / change / stop decision | 04 §Spikes → `spikes.md`; may settle ADR-8 | Product owner | M0 |
| Budget ceiling and target dates | 01 §Constraints | Product owner | Before M1 |
| First OEM family, pilot contractor, their FSM platform | 01, setup.md §1 | Product owner | Before M0 |
| Hosting region and managed Postgres provider | 05 §Operating environment | Product owner | Before M7 |
| Provider data-use terms recorded | 10 §Sensitive data | Product owner | Before the pilot |

### Changing the design

- Expensive-to-reverse choices get a new decision record in 05 §Decision records.
- Update `internal/store/migrations` to change the application schema. Run
  `design/tools/generate-schema.sh` to regenerate `schema.sql`.

## Documents

| # | Doc | Covers |
|---|---|---|
| 01 | [01-context.md](01-context.md) | Current situation and baseline, system boundary, releases, constraints, who resolves conflicts |
| 02 | [02-use-cases.md](02-use-cases.md) | Every use case: actor, inputs, rules, result, failure, agreed examples |
| 03 | [03-quality.md](03-quality.md) | Measurable response time, load, availability, accessibility, devices, recovery, cost, accuracy |
| 04 | [04-feasibility.md](04-feasibility.md) | Options compared, riskiest-assumption spikes, first increment, delivery plan |
| 05 | [05-architecture.md](05-architecture.md) | Components, communication, decision records, technology and operating environment |
| 06 | [06-data.md](06-data.md) | Records, identity, authority, constraints, change over time, migration, retention, deletion |
| 07 | [07-rules.md](07-rules.md) | Where rules live, state machines, transactions, duplicates, concurrent edits, interruptions, safety rules |
| 08 | [08-interfaces.md](08-interfaces.md) | API, events, files, external services: validation, errors, versioning, timeout behaviour |
| 09 | [09-interaction.md](09-interaction.md) | Screens, discovery, success and recovery, empty/loading/offline/denied states, usability test |
| 10 | [10-security.md](10-security.md) | Identity, authorization matrix, enforcement, sensitive data, audit, SSDF practices |
| 11 | [11-operations.md](11-operations.md) | Deployment, monitoring, failure and recovery, backups, restore drills, verification matrix |
| 12 | [12-events.md](12-events.md) | Every session event kind and payload, validity rules, the state reducer, model input mapping |
| 13 | [13-flows.md](13-flows.md) | Today's versus the future workflow; sequence diagrams for the key flows |
| 14 | [14-domain.md](14-domain.md) | Pure domain contract: ID types, sentinel errors, unit algebra & bounds, verbatim safety/bypass rules, transitions, FSM summary |
| 15 | [15-jobs.md](15-jobs.md) | All 17 River jobs (queues, unique keys, retries), PDFium/EXIF pipelines, CSV import, streaming export archive, email templates |
| 16 | [16-web.md](16-web.md) | HTTP middleware order, security headers/CSP, rate limiting, complete `/app/*` and `/admin/*` HTMX/SSE route maps |
| 17 | [17-mobile.md](17-mobile.md) | Native field apps, migration from Expo, offline sync, visit streaming and sunlight-readable design |
| 18 | [18-runtime.md](18-runtime.md) | Complete env catalog, PG connection pool & `LISTEN` multiplexer, `cmd/admin` CLI, Dockerfile, k6 load tests, OEM seed catalogue |
| — | [schema.sql](schema.sql) | The complete PostgreSQL 18 schema (tables, constraints, RLS, functions, grants) |
| — | [schema_test.sql](schema_test.sql) | Assertions about the schema, run as the runtime role |
| — | [openapi.yaml](openapi.yaml) | The complete HTTP API contract (OpenAPI 3.1) |
| — | [brain.md](brain.md) | Manual ingestion, retrieval, the diagnostic engine, evals |
| — | [mobile-studio.md](mobile-studio.md) | Prototype screen index for design review |
| — | [repo-layout.md](repo-layout.md) | Folder and file structure, naming, dependency rules, commands |
| — | [setup.md](setup.md) | Accounts, tools, data to gather, repo housekeeping |

## Checklist traceability

| Requirement | Where |
|---|---|
| 1 Understand the current situation | 01 §Current situation, §Baseline; 13 §Today versus with DuctDelta |
| 2 Draw the system boundary | 01 §System boundary, §Releases |
| 3 Specify required behaviour | 02 (19 use cases with examples), 13 |
| 4 Measurable quality requirements | 03 (incl. limits, locale) |
| 5 Constraints and conflict resolution | 01 §Constraints, §Resolving conflicts |
| 6 Compare ways to solve the problem | 04 §Options, §Cost model |
| 7 Test the riskiest assumption | 04 §Spikes |
| 8 Plan the first usable increment | 04 §First increment, §Delivery plan |
| 9 Choose the architecture | 05 §Components, §Decision records; 18 §Pooling & LISTEN |
| 10 Design the data | 06, schema.sql, schema_test.sql; 17 §SQLite |
| 11 Design rules and algorithms | 07, 12, 14, brain.md, 15 |
| 12 Define the interfaces | 08, openapi.yaml, 12, 16 |
| 13 Design the user interaction | 09, 16, 17 |
| 14 Security and privacy | 10, 16 §Middleware |
| 15 Technology and operating environment | 05 §Technology, §Operating environment; 18 |
| 16 Failure and recovery | 11, 07 §Interrupted operations, 15, 17 §Sync, 18 |

## Branching

Branch from `main` as `v2/<topic>` and open a pull request back to `main`.

## Glossary

- **Asset**: one physical unit at a site, identified by its nameplate.
- **Equipment model**: manufacturer + model family (e.g. Carrier 48TC). Manuals attach here.
- **Job**: one visit to one asset.
- **Session**: the guided diagnosis inside a job; an append-only log of events.
- **Step card**: one instruction from the brain (test, inspect, ask or conclude), with citations and safety notes.
- **Fix record**: what was found and done, confirmed by the tech at close.
- **Callback**: a later job on the same asset for a related fault; it labels the earlier fix record.
- **Library**: a tenant's manuals, their pages, fault codes and parts.
- **Tenant**: one customer company (a service contractor).
