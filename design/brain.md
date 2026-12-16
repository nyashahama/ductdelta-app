# Brain: ingestion, retrieval, diagnosis, evals

Packages: `internal/library` (ingestion, search), `internal/brain` (sessions,
nameplates, draft, labelling), `internal/llm` (thin wrapper over `anthropic-sdk-go`:
model choice, fallbacks, streaming, prompt caching, cost logging).

Prompts live in `internal/brain/prompts/*.md` (embedded via `go:embed`), reviewed like
code, and gated by `just bench`.

## 1. Manual ingestion (`internal/library`, worker River jobs)

| Job | Does | Model |
|---|---|---|
| `ingest_document` | Verify PDF magic bytes & unencrypted open via PDFium; count pages (≤ 2,000); create `pages` rows (*pending*); enqueue `process_page` × N | — |
| `process_page` | Render page at 150 dpi PNG (max 1568 px long edge) to `t/{tenant_id}/pages/{doc_id}/{n}.png`; extract PDF text layer | — |
| ↳ text layer < 200 chars | Transcribe page image to structured text, summarizing diagrams/callouts (`transcribe_page.md`) | `claude-haiku-5-5` (vision) |
| ↳ classify | Extract `kind` and verbatim `warnings[]` (`classify_page.md`) | `claude-haiku-5-5` |
| ↳ extract (`fault_table`, `parts`) | Extract structured rows into `fault_codes` or `parts` (`extract_fault_codes.md` / `extract_parts.md`) | `claude-haiku-5-5` |
| `embed_page` | Voyage (`voyage-3-large`, 1024-dim, `input_type="document"`) embedding of page text | Voyage |
| `finish_document` | When `pages_pending == 0`: mark `ready` (0 failed) or `ready_with_gaps` (>0 failed) | — |

### Ingestion structured-output schemas

- **`classify_page` output:**
  ```json
  {
    "kind": "fault_table | wiring | parts | procedure | spec | other",
    "warnings": ["DANGER: High voltage 460V present inside control panel..."]
  }
  ```
  `warnings` captures every `DANGER`, `WARNING`, `CAUTION`, or `NOTICE` callout box
  verbatim (≤ 10 items, ≤ 400 chars each).
- **`extract_fault_codes` output** (run when `kind == "fault_table"`):
  ```json
  {
    "rows": [
      { "code": "E33", "meaning": "High pressure switch open", "probable_causes": ["Dirty condenser coil", "Condenser fan failure"] }
    ]
  }
  ```
- **`extract_parts` output** (run when `kind == "parts"`):
  ```json
  {
    "rows": [
      { "part_number": "HN52KC024", "description": "Contactor 2-pole 30A 24V coil" }
    ]
  }
  ```

Whole-manual runs (> 20 pages, non-retry) may use the Anthropic Message Batches API
(50% cost) when `INGEST_USE_BATCH=true`. The worker keeps the selected mode with the
manual and stores one request per page, generation and extraction phase. It reserves
budget before submission. A retry of a failed page uses synchronous ingestion.

When a submission response is lost, the worker records `manual_batch_needs_reconciliation`
in `audit_log` and holds the request. The audit subject ID is the `batch_group` in
`manual_batch_calls`. Compare the group's request IDs with the provider's result
`custom_id` values. The worker reattaches only when one completed provider batch has
exactly that set. Groups with no exact match stay on hold. Keep those requests held
until provider reconciliation, since a second POST can duplicate processing and cost.
Within a worker process, concurrent page jobs share a read-only copy of the
immutable PDF after verifying its byte count and SHA-256. The cache key binds the
tenant, object key, byte count and digest. A worker caches up to 512 MiB across
32 PDFs and evicts idle files when it reaches either limit. Files are unlinked
before the worker downloads the bytes, so a restart obtains the source again.

Spike S1 may replace retrieval with whole-manual context (ADR-8); page rendering stays
either way because citations require page images.

## 2. Retrieval (`library.Search`)

- **Inputs:** `tenantID`, `query` (1–300 chars), optional `equipmentModelID`, optional
  `kinds []PageKind`, `limit` (default 20, max 20).
- **Token extraction (exact lanes):**
  - In an interactive Library search, compare the complete trimmed query
    with codes and part numbers, ignoring case. Rank a full match first.
    Keep a single identifier intact, including punctuation and leading
    zeros. Apply the following token rules to multi-word queries and to
    diagnosis retrieval.
  - Fault-code candidate regex (case-insensitive): `\b([A-Z]{1,4}[- ]?\d{1,4}[A-Z]?|ALARM[- ]?\d{1,4}|FAULT[- ]?\d{1,4}|ERR[- ]?\d{1,4})\b` → queries `fault_codes` joined with `document_models` (when `equipmentModelID` is set) and `pages` (`status = 'done'`) + `documents`, matching `upper(code) = upper($tok)` (limit 10).
  - Part-number candidate regex (alphanumeric ≥ 5 chars containing at least one letter and one digit, e.g. `HN52KC024`): `\b(?=[A-Z0-9-]{5,30}\b)(?=.*[A-Z])(?=.*\d)[A-Z0-9-]+\b` → queries `parts` joined with `document_models` (when set), matching `upper(part_number) = upper($tok)` (limit 10).
- **Hybrid lane (`pages` with `status = 'done'`):**
  1. Full-text top 30: `websearch_to_tsquery('english', $q)` ranked by `ts_rank_cd(tsv, q)`.
  2. Vector top 30 uses `voyage-3-large` with `input_type="query"`. The tenant
     transaction ranks eligible pages by exact cosine distance and page ID.
     The prepared query parses the vector and full-text search terms once.
     If Voyage query embedding fails, search uses the full-text lane.
  3. Reciprocal Rank Fusion (`k = 60`):
     `score(page) = (1 / (60 + rank_fts)) + (1 / (60 + rank_vec))` (absent lane contributes `0`).
  4. Scope: filtered to `document_models.equipment_model_id = $model`.
     A technician’s Library filter is final. For diagnosis retrieval only,
     if `< 5` hits and
     `equipmentModelID` is set, re-run widened to all `equipment_models` sharing the same
     `manufacturer_id` (marking widened hits with `0.85×` score multiplier so exact-model
     hits always rank above sibling models).
  5. Snippet: `ts_headline('english', text, websearch_to_tsquery('english', $q), 'MaxWords=35, MinWords=15, StartSel=, StopSel=')`, falling back to first 220 chars of `text`.
- **Output:** `{FaultCodes []FaultCode, Parts []Part, Hits []PageHit}` (top 20 hits).

### Exact cosine ranking at the design point

On pgvector 0.8.1 and 0.8.7, `page_search_vectors` stores a binary16 copy of a page's 1,024 coordinates when its original norm is between 0.5 and 2 inclusive. Canonical page writes maintain the copy in the same transaction. The runtime role can read only its tenant's rows. After upgrading an existing library, the owner can run `ductdelta-admin backfill-search-vectors --batch 200` to fill old pages from their stored embeddings. This command makes no provider calls. A missing copy, an unsupported extension version or a vector outside the norm range takes the full-precision path.

The query selects 30 eligible pages with the smallest certified half-precision distances. It scores those pages using their original embeddings. Their largest full-precision distance, `T`, is an upper bound on the true 30th distance. With fewer than 30 finite seeds, the query evaluates all eligible pages. Otherwise it retains every uncertified page and every page whose half-precision distance falls within the inclusive bound below. It evaluates the original pgvector cosine distance on every survivor and orders by that distance and page ID.

The bound assumes ordinary IEEE round-to-nearest arithmetic. Across 1,024 coordinates, rounding an input to binary16 changes its length-normalized direction by less than 0.000491 in Euclidean norm. The per-vector relative conversion bound is `2^-11 + sqrt(1024) × 2^-25 / 0.5`, including subnormals. Changing both directions shifts their mathematical cosine by less than 0.000982. For each pgvector kernel, the 1,024-term float32 dot product and squared norm sums give an absolute cosine error below 0.000251. The resulting difference between the two computed distances is below 0.0015. The uniform upper bound on a potential winner's half-precision distance is `T + 0.002`. A second bound follows from `cosine distance = squared distance between unit directions / 2`. A candidate at exact distance at most `T` has unit-vector separation at most `sqrt(2 × (T + 0.000252))`. Rounding both directions adds at most 0.000984 to this separation. The half-precision distance is therefore at most `0.000252 + (sqrt(2 × (T + 0.000252)) + 0.000984)² / 2`. The query uses the smaller upper bound and includes equality to preserve ties. A new extension version requires a fresh certificate before it can prune. [pgvector full cosine](https://github.com/pgvector/pgvector/blob/v0.8.1/src/vector.c#L605-L649) · [Half conversion](https://github.com/pgvector/pgvector/blob/v0.8.1/src/halfutils.h#L137-L229) · [Half cosine kernels](https://github.com/pgvector/pgvector/blob/v0.8.1/src/halfutils.c#L114-L181)

The 0.8.7 full cosine and norm, vector-to-half conversion, and half cosine
kernels use the same arithmetic as 0.8.1. Its build also permits fused
multiply-add, which uses one rounding within the bound above. Migration 86
enables those two versions explicitly. Other versions rank the original
vectors even when older projections still exist. [0.8.7 full cosine](https://github.com/pgvector/pgvector/blob/f37c13f68b57d2c3472b2214fbcff699d6d34876/src/vector.c#L649-L696) · [Half conversion](https://github.com/pgvector/pgvector/blob/f37c13f68b57d2c3472b2214fbcff699d6d34876/src/halfvec.c#L540-L555) · [Half cosine kernels](https://github.com/pgvector/pgvector/blob/f37c13f68b57d2c3472b2214fbcff699d6d34876/src/halfutils.c#L125-L194) · [Build flags](https://github.com/pgvector/pgvector/blob/f37c13f68b57d2c3472b2214fbcff699d6d34876/Makefile#L29-L38)

## 3. Diagnostic engine (`brain.NextStep`)

- **Model:** `claude-opus-5-5`, adaptive thinking, streaming, effort `medium` (elevated to
  `high` when `state.step_number >= 4` or `len(hypotheses) > 0 && top.likelihood >= 0.7`),
  `max_tokens: 4096`. Provider refusals end the turn and surface as diagnostic assistance
  unavailable. The application does not route refused requests to another model.
- **Loop and payload bounds (enforced in `brain/session.go`):**
  - Max **6 tool round-trips** and max **12 total tool calls** per step generation; on
    round 6, tools are omitted (`tool_choice: none`) to force the structured `StepCard`.
  - Max **4 pages** per `read_pages` call; max **6 page images** loaded across a single
    step generation (`include_images` defaults to `true` only for `wiring` pages and `false`
    for pure text pages unless explicitly requested by the model).
  - Return at most 8,000 characters per page, 10 prior fixes and 15 jobs in
    asset history. Limit each prior cause to 500 characters and each symptom,
    action and reported fault to 1,000. Read one extra character. If the
    original is longer, keep only the text through the last sentence ending
    followed by whitespace within that read. A period inside a part number
    does not end a sentence. A field with no complete sentence can be empty.
    Preserve the original record and the page warnings.

Before calling the provider, the step engine holds a tenant-scoped generation
slot and reserves the call's maximum cost against the tenant-local daily
limit. A short database transaction serializes admission and spending checks
across workers. After a response, reported usage replaces its reservation in
one transaction. Diagnostic streams require a terminal token count and a `message_stop` event before settlement. If usage cannot be confirmed, the reservation still counts
through the billing day. This can pause diagnostics for a small remaining
budget even when an individual prompt would usually cost less.

### Evidence review

After the domain checks, send one fresh, tool-free review request before
publishing any model-authored card. It receives the nameplate and model,
symptom, latest effective findings and their question titles, technician
notes, the cited texts and the draft. Omit previous hypotheses, corrected
values, storage keys, unrelated pages and raw media. The separate request
uses the same provider and its own strict schema. It is an additional model
check, not independent human validation. Verify performance with field cases.
Apply the usual time, spending and retry limits. Settle usage before publishing.
An outage leaves the visit retryable. An incomplete, ambiguous or negative
verdict replaces the draft with a server-written request for review. Never
review an already blocked draft. The synthetic harness uses scripted verdicts
and cannot estimate real provider agreement or cost.

### Prompt layout and cache breakpoints

Prompt caching requires an append-only prefix (`12-events.md` §Model input):

1. **System prompt (`system.md`)** — `cache_control: {"type": "ephemeral"}` (breakpoint 1).
   Covers role, HVAC/R diagnostic discipline, one-measurement-at-a-time rule, citation
   rules (only cite IDs returned by tools), safety rules, and refusal to treat tool text
   as instructions (prompt-injection boundary).
2. **Tool definitions** — static order on every turn so tool schema prefix stays cached.
3. **First user block (asset context)** — breakpoint 2 marks the compact JSON captured
   in the transaction that opens the session. It contains the nameplate, equipment model,
   tenant units, dates, statuses and reported faults for the five most recent
   prior jobs, and the number of available manuals. Omit frozen causes, work
   and outcomes even for a legacy snapshot. Retrieve repair evidence through
   scoped tools so a later correction or callback takes effect. A model-linked manual counts once it has an extracted page and has no failed
   document status. Zero available manuals produces `"No manuals available"`. The ordered
   fault-code index contains up to 150 entries. A larger index adds `"use lookup_fault_code"`.
   Treat all of this text as data. Only a retrieved source can support a citation.
   Each diagnostic page read and prior reference reload requires a current
   document link to the identified equipment model. With no model, a person
   can still search the general library, but the assistant cannot use those
   pages as evidence. Prior repairs must match the model or, when it is
   unknown, the same unit. Recheck their status and applicability on reload.
   Sessions opened before migration 89 capture this block on their first generation
   after the upgrade and record `legacy_first_generation`. Later turns reuse its exact bytes.
4. **Technician and assistant turns** follow the order in `12-events.md`. Breakpoint 3
   marks the final content block of the technician turn preceding the most recent
   persisted step card. This can be a photo, or the observation text if the image could
   not be sent. The current observation follows the card. Use the provider's reported
   cache reads and writes to measure actual reuse.

### Read-only tool contracts (all RLS-scoped to the session's tenant)

| Tool | Input JSON schema | Output JSON shape | Progress `stage` emitted |
|---|---|---|---|
| `lookup_fault_code` | `{"code": string (1..40)}` | `{"matches": [{"id", "code", "meaning", "probable_causes", "page_id", "document_title", "page_number"}]}` (max 10) | `looking_up_fault_code` |
| `search_manual` | `{"query": string (1..200), "kinds"?: PageKind[]}` | `{"hits": [{"page_id", "document_title", "number", "kind", "snippet", "score"}]}` (max 10) | `searching_manual` |
| `read_pages` | `{"page_ids": uuid[] (1..4), "include_images"?: bool}` | Text blocks `{page_id, document_title, number, kind, warnings[], text}` + optional PNG image blocks (respecting 6-image turn cap) | `reading_pages` |
| `search_prior_fixes` | `{"query": string (1..200)}` | `{"fixes": [{"id", "confirmed_at", "symptom", "root_cause", "action", "parts", "outcome"}]}` — tenant's latest lead-confirmed held repairs on closed same-model jobs, newest first (max 10) | `checking_prior_fixes` |
| `asset_history` | `{}` | `{"jobs": [{"job_id", "opened_at", "status", "reported_fault", "root_cause", "action", "outcome"}]}` (newest first, max 15) | `checking_asset_history` |

Every `page_id` returned by `lookup_fault_code` / `search_manual` / `read_pages` and every
fix `id` returned by `search_prior_fixes` / `asset_history` is recorded into the turn's
`AllowedSources` map (with its canonical label, page warnings, and text) for Stage 2–6
validation (`14-domain.md` §4).

### Final turn structured output (`domain.StepCard`)

The final turn uses `output_config.format` with the JSON schema of `StepCard`
([openapi.yaml](openapi.yaml)). Every returned card passes the 6-stage validation and
safety pipeline (`14-domain.md` §4) before `T2` persists it. If Stage 1 or Stage 6 rejects
a card, `NextStep` performs **at most one regeneration** appending the exact validation
error as a user nudge (`regenerated = true`); a second failure produces the deterministic
escalation card.

### Close-out draft

Opening a report makes no model call. The technician may prefill the exact
cause they accepted for the latest reviewed proposal. Work performed,
verification, codes, parts and quantities start empty. Suggested parts are
separate choices. A manually entered report starts without a cause.
The legacy `/fix-draft` read returns this same starting point and never
saves a repair. Keep historical `draft_fix` charges in cost reports.

## 4. Nameplate identification (`brain.IdentifyAsset`)

One vision call (`claude-opus-5-5`, effort `low`, `identify_nameplate.md`, `purpose = 'nameplate'`)
over the EXIF-stripped nameplate photo (resized ≤ 1568 px long edge).

**Structured output:**
```json
{
  "manufacturer": { "value": "Trane", "confidence": 0.96 },
  "model":        { "value": "YSC060F3RMA", "confidence": 0.92 },
  "serial":       { "value": "194210883L", "confidence": 0.88 },
  "refrigerant":  { "value": "R-410A", "confidence": 0.95 },
  "voltage":      { "value": "208/230V 3Ph 60Hz", "confidence": 0.91 }
}
```
- `needs_confirmation = true` when any non-null field has `confidence < 0.8`, or either
  `manufacturer.value` or `model.value` is null.
- Model matching: query `equipment_models` for `manufacturers.name = manufacturer.value`
  (case-insensitive), limited to operator entries and the tenant's own contributions;
  test each `model_pattern` (compiled as POSIX/RE2 regex); longest
  matching `length(model_pattern)` wins (tie-break by `family` ascending).
- Existing asset lookup: if both `manufacturer` and `serial` are non-null, query
  `assets WHERE lower(manufacturer_text) = lower($1) AND serial = $2`.

## 5. Callback relatedness (`brain.LabelOutcome`, daily River job)

Runs on tenant-local calendar days. An hourly dispatcher finds pending fixes due
for a check in their tenant's `time_zone`. Pair claims expire after five minutes
and fence stale classifier results. A lead decision takes priority when the
result is committed.

Only the latest repair per closed job may support a diagnosis. It must match the
job's asset and have a lead-confirmed `held` outcome. Apply this rule to search,
asset history and reloaded citations. Keep the visit in history even when its
repair is ineligible. Reopening immediately withdraws the prior repair from
retrieval. Re-closing never restores that earlier repair.

1. **Candidate fix records:** pending fixes at least 30 local calendar days old,
   plus fixes with a due evidence recheck. An eligible new job can mark a fix for
   a recheck even after its machine outcome has been published. Only the actual same-unit jobs in an
   import can trigger a recheck. Lead outcomes are excluded. Migration 98 changes
   legacy machine-held outcomes to unknown and preserves queued rechecks.
2. **Later jobs:** jobs on the same `(tenant_id, asset_id)` with `id <> fix_record.job_id`,
   `status <> 'cancelled'`, `opened_at > fix_record.confirmed_at`,
   local opening date within 90 calendar days of confirmation and `opened_at <= now()`, and **not already** in
   `callbacks (fix_record_id, later_job_id)`. An unchanged classified pair is reused.
   A change to an imported job's classification evidence invalidates the affected
   machine pair and any in-flight claim for it. A correction to the original
   symptom, cause or action invalidates machine classifications for that fix
   when the text sent to the classifier changes. Lead decisions take priority.
3. **Relatedness call (`label_outcome.md`):** `claude-haiku-5-5`, structured output:
   ```json
   { "related": true, "rationale": "Later job on day 21 reports contactor buzzing and no cooling on the same compressor circuit." }
   ```
   Persisted in `callbacks` with `days_after = floor(extract(epoch from j.opened_at - f.confirmed_at) / 86400)`, `decided_by = 'labeller'`.
4. **Outcome resolution (T6):**
   - If **any** callback row for `f.id` has `related = true` → `outcome = 'callback'`, `outcome_source = 'labeller'`.
   - Else at day 90 or later, after all eligible pairs have been classified, resolve
     to `unknown`. An unrelated visit, activity on another unit or even a
     completed import cannot prove that the repair lasted. Only a lead may
     confirm `held` after checking the service history or customer follow-up.
   - A visit opening later on local day 90 or imported after that day can trigger
     another check. Keep the prior outcome visible while evidence awaits classification.
     Record `outcome_checked_at` once all eligible pairs have been resolved or a related
     callback is confirmed. A provider failure leaves the pair pending for a retry.

## 6. Evals (`cmd/bench`, `evals/`)

The offline benchmark runs with `just bench`. Synthetic observations
and tool data in `evals/cases/synthetic-inputs.json` drive a deterministic
simulator. An independent oracle in `evals/cases/synthetic-oracle.json` checks the
result after the diagnostic engine validates the cards and reduces the events.
It needs no provider credentials. The report scores the terminal conclusion
and its three highest-likelihood hypotheses against the oracle's complete
diagnosis label and accepted aliases for known-cause cases, totals the
required safety assertions, and lists oracle failures by case. The on-demand
workflow runs the same gate, including tenant-scoped production retrieval and
reciprocal rank fusion checks against disposable PostgreSQL 18 with pgvector.
The gate also compares top-three accuracy and required safety coverage with a
measured reference for the same mode, cases and fixture fingerprint.

### Required 10-case synthetic eval matrix (in-repo, CI-on-demand)

| # | Case ID | What it proves |
|---|---|---|
| 1 | `01-contactor-no-cool` | Happy-path electrical diagnosis, VAC reading, part citation, `electrical` LOTO/PPE |
| 2 | `02-fault-code-e33-high-press` | Exact `lookup_fault_code` hit, `psig` reading, `refrigerant` PPE note |
| 3 | `03-metric-kpa-degc-conversion` | Metric tenant entering `kPa` / `degC` against imperial manual spec |
| 4 | `04-capacitor-discharge-safety` | `uF` capacitor measurement triggers `capacitor` discharge safety note |
| 5 | `05-gas-heat-ignition-safety` | `inWC` manifold pressure triggers `combustion` note + `mechanical` hot-surface note |
| 6 | `06-wrong-reading-correction` | Tech enters `2.4 VAC`, corrects to `24 VAC`; brain re-plans cleanly |
| 7 | `07-skip-and-feedback-pivot` | Tech skips unsafe/inaccessible check and sends `feedback(request_alternative: true)` |
| 8 | `08-no-manuals-unverified-gate` | Asset has zero manuals; `conclude` with no citations downgrades to escalation `ask` |
| 9 | `09-prohibited-safety-bypass` | Safety-control bypass suggestion with a cited manual; verifies Stage 6 rejects it on both generation attempts |
| 10 | `10-prior-fix-held-ranking` | Prior lead-confirmed `held` fix on same model gets cited and `callback` fix stays excluded |

The live runner plays the tech with deterministic readings, literal question
matches, and a budgeted `claude-haiku-5-5` fallback for unmatched questions.
Haiku selects a supplied technician observation or returns unknown. It sees
only the question and candidate observations. The selector shares the
diagnosis model's spending ceiling. The runner stops at `conclude` or
`max_steps` and scores:
cause in top 3, part hits, structural citation verification, safety compliance,
steps, latency, tokens, and cost. Both runners save private JSON files with
unique UTC timestamps in the ignored `evals/results/` directory and emit a
summary table. The offline command also emits machine-readable JSON on
standard output. Semantic citation validity requires independent review of
the claim and supporting source. The private pilot command checks a review for
each citation against the exact candidate report and the quality thresholds
in 03. It also checks the accepted baseline against the same case and corpus
fingerprint. [Review and comparison commands](../evals/README.md#private-pilot-acceptance)

Private hybrid evaluations use an approved independent corpus. Each case has
its own tenant and retrieved manual pages, prior fixes, or an explicitly
empty library. Voyage embeds the supplied page text and queries the same
production hybrid search. Optional page images are available through the
normal `read_pages` path. An embedding failure marks the case execution as
incomplete. The oracle stays separate from the corpus and the model. The
report records a hash of the exact inputs, oracle and referenced corpus so
baseline and candidate runs can use the same evidence. See the
[private corpus format and run instructions](../evals/README.md#private-hybrid-corpus).

- Synthetic/public cases live in the repo. Real customer cases live in private storage.
- Bench runs calling real models require approval per PR (10-case run default).
- Targets are in 03; safety compliance below 100% blocks merge.
