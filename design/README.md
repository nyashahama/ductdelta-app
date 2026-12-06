# DuctDelta v2 design

DuctDelta is a field-diagnosis copilot for commercial HVAC/R technicians. A tech
identifies the unit, describes the fault, and the app walks them through the
diagnosis one step at a time. Every step cites the OEM manual or a prior fix. Each
job ends as a structured fix record, labelled later by whether the unit came back.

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
| — | [brain.md](brain.md) | Manual ingestion, retrieval, the diagnostic engine, evals |
| — | [repo-layout.md](repo-layout.md) | Folder and file structure, naming, dependency rules, commands |
| — | [setup.md](setup.md) | Accounts, tools, data to gather, repo housekeeping |

## Checklist traceability

| Requirement | Where |
|---|---|
| 1 Understand the current situation | 01 §Current situation, §Baseline |
| 2 Draw the system boundary | 01 §System boundary, §Releases |
| 3 Specify required behaviour | 02 |
| 4 Measurable quality requirements | 03 |
| 5 Constraints and conflict resolution | 01 §Constraints, §Resolving conflicts |
| 6 Compare ways to solve the problem | 04 §Options |
| 7 Test the riskiest assumption | 04 §Spikes |
| 8 Plan the first usable increment | 04 §First increment, §Delivery plan |
| 9 Choose the architecture | 05 §Components, §Decision records |
| 10 Design the data | 06 |
| 11 Design rules and algorithms | 07, brain.md |
| 12 Define the interfaces | 08 |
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
