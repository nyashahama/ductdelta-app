# 01 Context, boundary and constraints

## Current situation

**Who is involved at a typical commercial HVAC/R service contractor (10–200 techs)**

| Person | Goal | How they do it today |
|---|---|---|
| Apprentice / junior tech | Find the fault and fix it in one visit | Read the controller fault code; search the manual PDF on their phone or the OEM app; call a senior tech or the OEM support line; watch videos and read forums; sometimes swap parts on a hunch |
| Senior tech | Fix their own jobs; help juniors | Experience; takes 5–15 phone calls a week from juniors |
| Service manager | Fewer callbacks, techs productive, margins | Reviews job notes in the field-service management (FSM) platform; chases repeat visits after they happen |
| Dispatcher | Right tech, right parts, right job | FSM schedule; little insight into why jobs repeat |

**Existing systems:** an FSM platform (work orders, dispatch, customer and equipment
records, invoicing); OEM portals and apps for manuals; supply-house accounts for
parts; phone and chat groups. Diagnosis knowledge is recorded nowhere structured:
job notes are free text, and the real cause often goes unrecorded.

**Problems to remove:** long time on site before the cause is known, wrong parts
ordered, repeat visits, interrupted senior techs, knowledge leaving with retirees.

## Baseline

The starting numbers are unknown until Phase 0 measures them (04 §Delivery plan, M0).
Without them we cannot tell whether v2 helped.

| Metric | Definition | Source | Method |
|---|---|---|---|
| Time to diagnosis | Arrival on site → cause identified | Ride-alongs + FSM timestamps | Observe 10+ jobs over 2–3 ride-alongs; compare with FSM on-site times |
| First-time fix rate | % jobs with no return visit to that asset within 30 days | FSM export, 12 months | Query by asset and date |
| 30/90-day callback rate | % jobs followed by a related job on the same asset | FSM export | Same; relatedness judged by the service manager on a sample of 50 |
| Wrong-part rate | Parts returned or unused ÷ parts ordered for repairs | Supply-house returns, invoices | Sample 3 months |
| Senior interruptions | Calls from juniors per senior per week | Self-log | 2 weeks |
| Lookup time | Minutes spent finding manual information per job | Ride-alongs | Stopwatch |

### Comparing visits

Count visits separately from work orders and units. Follow each eligible closed
visit from its close time to the end of local day 30 and day 90. A later visit
on the same unit counts once for any return, including a planned visit or an
unrelated repair. A related callback needs an explicit link to the earlier
visit and the same fault. Paperwork is excluded. Compare all eligible calls,
including those without DuctDelta activity, by family and difficulty.

Report the first supporting reference, whether the window has elapsed and
the state of the evidence separately. A confirmed return counts even in a
partial file. A missing unit, an unmatched job or an unclassified visit can
prevent a negative conclusion. Show open visits and immature windows. Only a
complete, elapsed window can say no return was recorded. This calculation
never marks a fix held or changes retrieval. Direct lead decisions stay separate.

Use an independent expected count of eligible visits and a statement that
the history covers the period without gaps. If either is absent or the count
differs, withhold negative findings. Match app activity on the exact work
order, unit reference and a single visit interval. Leave ambiguous sessions
and repairs unassigned. Separate guided visits (a step was issued), attempted
sessions without a step, matched orders with no guidance, external calls and
unlinked records. Account for every visit in scope. A callback without a
matching dated return needs investigation even if a later report says held.

Interview script (5–10 service managers, 3–5 techs): walk through the last hard job;
where the time went; what was looked up and where; what part was ordered and whether
it was right; what a callback costs; which OEM families dominate their work; which
FSM they use.

Method and anonymized aggregates are recorded in `design/baseline.md` when measured.
Raw customer numbers stay in private storage.

## System boundary

```
               ┌──────────────────────── DuctDelta owns ────────────────────────┐
 Customer ───▶ │ manual library (pages, fault codes, parts index — derived)     │
 uploads PDFs  │ assets as captured in app · diagnostic sessions · step cards   │
               │ fix records · outcome labels · app users and roles             │
               └───────▲───────────────▲───────────────────▲──────────────────┬─┘
   person controls     │               │ jobs/history      │ prompts, pages,  │ codes
   every physical      │               │ (CSV now,         │ audio            │
   action, safety      │               │  FSM API later)   ▼                  ▼
   decision, confirmed │           ┌───┴─────┐   ┌────────────────────┐  ┌─────────┐
   cause/action/parts  │           │ FSM     │   │ Claude · Voyage ·   │  │ Email   │
                    Technician /   │ platform│   │ Deepgram (providers)│  │ provider│
                    Lead / Admin   └─────────┘   └────────────────────┘  └─────────┘
```

| Area | Owner | Notes |
|---|---|---|
| Physical work and safety decisions | The technician | The app advises; the tech decides and is responsible on site |
| Confirmed cause, action, parts in a fix record | The technician (lead may correct) | The brain's proposal is stored separately for accuracy measurement |
| Outcome overrides | Lead | Overrides the automatic callback label |
| Work orders, scheduling, customers, invoicing, inventory | FSM platform | DuctDelta mirrors only what it needs (jobs, assets, history) |
| Manual originals | OEM (licensed to the customer) | Uploaded by the customer; used only inside that tenant |
| Parts catalog, price, ordering | Supply house | DuctDelta shows part numbers only |
| Model inference, embeddings, speech | Providers | Called by DuctDelta; no provider stores state we depend on |

**Information crossing the boundary**

| Flow | Direction | Form | Release |
|---|---|---|---|
| Jobs, assets, service history | FSM → DuctDelta | Manual entry or CSV import | R1 |
| Same | FSM → DuctDelta | FSM API | Later |
| Fix-record summary as a job note | DuctDelta → FSM | FSM API | Later |
| Manuals | Customer → DuctDelta | PDF upload | I1 |
| Prompts, page text and images, photos | DuctDelta → Claude | HTTPS | I1 |
| Page text | DuctDelta → Voyage | HTTPS | I1 |
| Audio clips | DuctDelta → Deepgram | HTTPS | R1 |
| Sign-in codes | DuctDelta → email provider → user | HTTPS / email | I1 |

## Releases

| Release | Contents | Leaves out |
|---|---|---|
| **I1: web diagnosis** (first usable increment) | Sign-in; tenant, users and roles; manual upload and ingestion; library search and page viewer; asset creation with nameplate photo identification; guided session with step cards and citations; close-out to a fix record; lead review. Server-rendered pages that work in a phone browser. Online only. | Native app, voice, offline, imports, outcome labelling |
| **R1: pilot** | I1 + native mobile app (camera, push-to-talk voice, offline capture, page pre-fetch), CSV import of assets and job history, automatic callback labelling, hardening (load test, restore drill, security review) | FSM API, write-back, parts ordering |
| **Later** | FSM integration and write-back, parts lookup with supplier stock, OEM-supplied shared libraries, cross-tenant learning (with consent), telemetry and predictive maintenance, other verticals, billing | — |

## Constraints

| Constraint | Value | Consequence |
|---|---|---|
| Team | One developer (the owner) working with Claude Code; skills Go, TypeScript, SQL | Modular monolith, managed services, few dependencies, heavy automation |
| Budget | **Owner to set.** Suggested ceiling before the pilot: $300/month infrastructure + API | Pay-per-use providers; one small region; bench runs limited to agreed budgets |
| Deadline | **Owner to set.** Suggested: I1 by week 6, pilot (R1) by week 12 after spikes | Scope gives way first (see below) |
| Existing technology | Nothing reused from v1. PostgreSQL 18 required. Tests use disposable Unix-socket-only clusters with non-owner runtime roles | Fixed in 05 and 06 |
| Legal and contractual | OEM manual copyright; customer data-processing agreement before the pilot; provider terms (Anthropic commercial API terms on data use, to confirm when contracting); applicable privacy law of the pilot's jurisdiction; refrigerant record rules (the in-app log is a convenience, not the regulatory record, until validated) | Tenant-scoped manuals; DPA template before pilot; data inventory in 10 |
| External dependencies | Anthropic, Voyage, Deepgram, email provider, host, managed Postgres, Apple and Google app review | Each sits behind an interface with a timeout and degraded behaviour (11) |

## Resolving conflicts

- **Decision owner:** the product owner (repository owner) decides all trade-offs and
  records the expensive-to-reverse ones as decision records in 05.
- **Priority order when goals collide:** (1) safety rules, (2) data integrity and privacy,
  (3) the agreed date, (4) scope.
- Example: a fixed pilot date and a feature that needs another month. The feature is
  deferred, unless it is required by a safety or privacy rule, in which case the date moves.
- Changes to scope are made in the weekly review (04) and noted in the delivery plan.
