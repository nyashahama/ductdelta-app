# DuctDelta v2 design

DuctDelta is a field-diagnosis copilot for commercial HVAC/R technicians. A tech
identifies the unit, describes the fault, and the app walks them through the
diagnosis one step at a time. Every step cites the OEM manual or a prior fix. Each
job ends as a structured fix record, labelled later by whether the unit came back.

## Status

**Design v1.1: complete for SDLC phases 1–3** (define, feasibility and plan, design).
Everything below is the agreed contract that implementation builds on. Code that
disagrees with the design is a bug in one of them; fix whichever is wrong, in the
same pull request.

*v1.1 hardening:* fixes reopened-job multi-fix-record support, multi-model `fault_codes`/
`parts` sharing via `document_models`, fenced step-generation leases (`pending_step_attempt`)
with `LISTEN`-before-replay and thin `NOTIFY` envelopes, R2-enforced SHA-256 manual
uploads, `exports` tracking and `purge_llm_calls()` retention, HMAC-hashed sign-in codes
with absolute session lifetimes, `Idempotency-Key` retries, `feedback` events,
the 6-stage deterministic safety pipeline, back-office `/admin` UX, low-cardinality
Prometheus metrics, and full alignment with the scaffolded `apps/site` and `cmd/admin` layout.

Machine-checked parts:

| Artifact | Check |
|---|---|
| [schema.sql](schema.sql) | Applied to a disposable PostgreSQL 18 + pgvector cluster and asserted by [schema_test.sql](schema_test.sql) (`design/tools/check-schema.sh`, CI workflow `schema`) |
| [openapi.yaml](openapi.yaml) | Linted with Redocly (`design/tools/redocly.yaml`, CI workflow `schema`) |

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

- Any behaviour change updates the relevant doc (and `schema.sql` / `openapi.yaml` /
  `12-events.md` if affected) in the same pull request as the code.
- Expensive-to-reverse choices get a new decision record in 05 §Decision records.
- After M1, migrations replace `schema.sql` as the schema's source of truth and
  `schema.sql` is regenerated from them; until then `schema.sql` wins.
- The design version in this section is bumped on any change to scope (01), use cases
  (02) or the contracts (schema, API, events).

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
| — | [schema.sql](schema.sql) | The complete PostgreSQL 18 schema (tables, constraints, RLS, functions, grants) |
| — | [schema_test.sql](schema_test.sql) | Assertions about the schema, run as the runtime role |
| — | [openapi.yaml](openapi.yaml) | The complete HTTP API contract (OpenAPI 3.1) |
| — | [brain.md](brain.md) | Manual ingestion, retrieval, the diagnostic engine, evals |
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
| 9 Choose the architecture | 05 §Components, §Decision records |
| 10 Design the data | 06, schema.sql, schema_test.sql |
| 11 Design rules and algorithms | 07, 12, brain.md |
| 12 Define the interfaces | 08, openapi.yaml, 12 |
| 13 Design the user interaction | 09 |
| 14 Security and privacy | 10 |
| 15 Technology and operating environment | 05 §Technology, §Operating environment |
| 16 Failure and recovery | 11, 07 §Interrupted operations |

## Branching

- `rewrite` is the v2 integration branch. It merges into `main` only when v2 is complete.
- Work happens on `v2/<topic>` branches cut from `rewrite` and merged back by pull request.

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
