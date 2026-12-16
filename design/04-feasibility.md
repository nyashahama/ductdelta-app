# 04 Feasibility and delivery

## Options

Costs are relative for a one-developer team: L(ow), M(edium), H(igh).

| Option | Build | Run | Support | Change | Replace | Verdict |
|---|---|---|---|---|---|---|
| A. Extend an FSM platform (an add-on in its marketplace) | M | L | M | H (bound to their UI and release rules) | H | Reject for now: ties us to one FSM, little control of camera, sessions and offline. Revisit as a distribution channel |
| B. Buy a generic "chat with your documents" product | L | M | L | H (no control of rules) | L | Reject: no structured sessions, safety validation, citations we can check, or outcome data, which is the point of the product |
| C. Remote-expert video tools (human experts) | L | H (people) | M | M | L | Reject: does not scale and records no structured data. Could be an escalation path later |
| D. **Build on hosted model APIs (Claude, Voyage, Deepgram)** | M | M (usage-based) | M | L | M (providers behind interfaces) | **Chosen** |
| E. Build on self-hosted open models | H | H (GPUs) | H | M | M | Reject: worse vision and long-document performance, far more operations work |

Buy-versus-build inside option D:

| Capability | Choice | Instead of |
|---|---|---|
| Task queue | River (open-source Go library on Postgres) | Writing our own; Redis/SQS; Temporal |
| Vector search | pgvector inside Postgres | Pinecone, Qdrant (another system to run and keep in sync) |
| Authentication | Built in: email codes (small, well understood) | Clerk/Auth0 (cost, another dependency; revisit for SSO) |
| Speech-to-text | Deepgram behind an interface | On-device recognition (weaker in noise) |
| PDF rendering | PDFium via go-pdfium | Commercial PDF SDKs |
| Object storage | Cloudflare R2 (S3 API) | Storing blobs in Postgres |

## Cost model

Unit economics for the chosen option, at Claude API list prices when this was
written (Opus 5.5: $4 per million input tokens, $20 output, $0.20 cache reads;
Haiku 5.5: $0.10 / $0.50). Spike S4 replaces these estimates with measurements.

| Item | Assumption | Estimate |
|---|---|---|
| One model call | ~30k cached prefix tokens read ($0.006), ~6k new input ($0.024), ~2k output incl. thinking ($0.040) | ≈ $0.07 |
| One step generation | 2–3 calls (tool round trips) plus one separate evidence review for a publishable draft | Earlier estimate ≈ $0.10–0.20 before review |
| One session | 6–8 steps + nameplate + draft | ≈ $0.80–1.60: **the $1.00 target (03) is at risk** |
| Ingesting one page | Haiku transcribe/classify/extract via Batches + Voyage embedding | ≈ $0.002–0.01 (target ≤ $0.02) |
| A 300-page manual | | ≈ $1–3 once |
| Callback labelling | 1 Haiku call per later job | < $0.001 |
| Per tech per month | 60 sessions | ≈ $50–100 LLM + ≈ $2 infrastructure share |

These estimates predate the evidence review call. Measure total model spend, failed turns and retries across the pilot before pricing. A per-tech subscription must sit well above ≈ $100/month of model cost
at heavy use. Levers, in order: fewer tool round trips per step (prefetch the likely
pages into the cached asset context), lower effort for routine steps, smaller page
payloads (text before images), then a cheaper model for non-concluding steps if the
bench shows no loss. S4's threshold (≤ $0.15 per step) is set so the $1.00 target holds.
Revisit after S4 and after the first pilot month.

## Spikes (M0): test the assumptions most likely to break the plan

Each spike is time-boxed, uses real material from 01 §Baseline, and lives in
`cmd/spike/` (deleted once the decision is recorded). Results go into
`design/spikes.md` with the numbers and the decision.

| # | Assumption | Exact test | Proceed | Change direction | Stop / rethink |
|---|---|---|---|---|---|
| S1 | Claude with the tenant's manuals can diagnose real faults with valid citations | 20 real past jobs with known causes; one real manual set; a scripted tech answers from the job record. Run two variants: (a) retrieval over pages, (b) the whole manual in context (PDF input, prompt-cached) | Top-3 ≥ 60% and citation validity ≥ 90%, no safety violation | 35–60%: add structured fault trees extracted from manuals, try a larger model, improve retrieval; re-test once | < 35% after one round of changes: the product becomes a manual-search tool, not a diagnostician |
| S2 | Nameplates can be read from field photos | 30 real nameplate photos, including weathered and angled ones | ≥ 90% exact model and serial | 70–90%: add a guided re-shoot and barcode/QR reading | < 70%: manual entry becomes the main path; photo is an assist |
| S3 | Speech works next to running equipment | 20 recordings beside a running condensing unit/RTU, domain terms included | Word error ≤ 15% on domain terms with keyword boosting | Push-to-talk with a confirm-before-send transcript | Typed input only for R1 |
| S4 | The expensive path is fast and cheap enough | 20 step generations from S1, measured | p95 ≤ 15 s and ≤ $0.15 per step | Lower effort, smaller context, cache tuning | Rethink the session design (fewer, larger steps) |

S1 also decides decision record ADR-8 (retrieval versus whole manual in context). If
(b) matches (a) at acceptable cost, ingestion shrinks to page rendering for citations.

## First increment (I1: web diagnosis)

The smallest end-to-end workflow that gives value: a lead uploads a manual, a tech
on a phone browser identifies a unit, gets guided step cards with citations, and
closes with a fix record a lead can review.

It exercises every important boundary: authentication and tenancy (RLS), object
storage, ingestion workers, retrieval, Claude with tools and structured output, card
validation and safety rules, append-only events, transactions on close, and the
back office. It leaves out the native app, voice and offline, which build on the
same API.

## Delivery plan

Owner of every item: the product owner, with Claude Code implementing on request.
Estimates are working days for one developer; they are revised at each weekly review.

| M | Branch (`v2/…`) | Depends on | Estimate | Done when |
|---|---|---|---|---|
| M0 | `spikes` | Manuals, jobs, photos from 01 | 5–7 | `design/spikes.md` records results and the go / change / stop decision |
| M1 | `foundation` | — | 3 | Module, domain types, migrations, testkit clusters, CI green |
| M2 | `auth` | M1 | 3 | UC1, UC11; RLS tests prove tenant isolation |
| M3 | `library-ingest` | M1, S1 | 5 | UC2 with page viewer |
| M4 | `library-search` | M3 | 3 | UC3 meets the search latency target on seeded data |
| M5 | `brain-session` | M4 | 5 | Step cards with validated citations and safety rules |
| M6 | `bench` | M5 | 3 | Bench runs 10 synthetic cases in CI-on-demand and the private set locally |
| M7 | `web-session` | M5 | 5 | UC4–UC7, UC9 in the browser → **I1 complete** |
| M8 | `usability-i1` | M7 | 3 | 3–5 techs tested (09 §Usability test); backlog updated |
| M9 | `mobile-shell` | M2 | 5 | Sign-in, jobs, design system on device |
| M10 | `mobile-session` | M7, M9 | 7 | Camera, push-to-talk voice, step cards over SSE |
| M11 | `offline` | M10 | 5 | UC8 including kill/reboot tests |
| M12 | `import-outcomes` | M7 | 4 | UC10, UC12 |
| M13 | `hardening` | all | 4 | Load test, restore drill, security review pass → **R1 pilot** |

Rough total: about 12 weeks after the spikes, before slippage.

**Working in small batches** (DORA): each pull request does one thing, aims for
≤ 400 changed lines excluding generated code, merges into `rewrite` within two
working days, and keeps `rewrite` green. Large items split behind incomplete-but-safe
seams (an unused endpoint, a hidden page) rather than long-lived branches.

**Review cadence:** weekly review (demo, bench results, cost and latency numbers,
backlog reprioritization, decisions recorded). Pull requests reviewed as they open.

**Feedback into the backlog:** pilot feedback, bench failures and usability findings
become GitHub issues labelled `feedback`, `bench-fail` or `ux`, triaged at the weekly
review. Every real diagnosis the brain got wrong becomes a private bench case before
it is fixed.
