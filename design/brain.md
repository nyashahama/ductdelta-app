# Brain: ingestion, retrieval, diagnosis, evals

Packages: `internal/library` (ingestion, search), `internal/brain` (sessions,
nameplates, labelling), `internal/llm` (thin wrapper over `anthropic-sdk-go`:
model choice, fallbacks, streaming, cost logging).

## 1. Manual ingestion (worker, River jobs)

| Job | Does | Model |
|---|---|---|
| `ingest_document` | Check the PDF opens; count pages; create `pages` rows (*pending*); enqueue one `process_page` per page | — |
| `process_page` | PDFium renders the page at 150 dpi to PNG (object store) and extracts the text layer | — |
| ↳ text layer < 200 characters | Transcribe the page image to text, describing diagrams briefly | `claude-haiku-5-5` (vision) |
| ↳ classify | `kind` and `warnings[]`, via structured output | `claude-haiku-5-5` |
| ↳ extract (fault_table and parts pages) | Rows into `fault_codes` / `parts`, via structured output | `claude-haiku-5-5` |
| `embed_page` | Voyage embedding of the page text | Voyage |
| `finish_document` | When no page is *pending*: status *ready*, or *ready_with_gaps* listing failed pages | — |

Whole-manual runs use the Message Batches API (half price) when not urgent. Every
step is idempotent per page (07 T5). Spike S1 may replace retrieval with whole-manual
context (ADR-8); page rendering stays either way, because citations need page images.

## 2. Retrieval (`library.Search`)

- Inputs: query, equipment model, optional page kinds, tenant (from context).
- **Exact lanes first:** tokens that look like fault codes (`E33`, `LPS-2`, `Alarm 105`)
  query `fault_codes` joined through `document_models` for the asset's equipment model;
  tokens that look like part numbers query `parts` the same way.
- **Hybrid lane:** top 30 by `ts_rank` on `tsv` + top 30 by cosine distance on
  `embedding` (with `SET LOCAL hnsw.iterative_scan = relaxed_order` on pgvector 0.8+
  so multi-tenant RLS and `document_models` predicates never starve small tenants of
  recall), fused by reciprocal rank (k = 60). Filtered to the asset's equipment
  model via `document_models`; widened to the manufacturer if fewer than 5 hits.
- Output: `PageHit{PageID, DocumentID, DocumentTitle, Number, Kind, Snippet, Score}`.

## 3. Diagnostic engine (`brain.NextStep`)

**Model:** `claude-opus-5-5`, adaptive thinking, streaming, effort `medium` (set
explicitly; `high` when concluding), server-side refusal fallbacks enabled.

**Prompt layout (for prompt caching):**
1. System prompt (frozen, cached): role, safety rules, step-card contract, citation rules.
2. Asset context (cached per session): nameplate, equipment model, service-history
   summary, the model's fault-code table.
3. Session events as messages, append-only (never rewritten, so caching holds).

**Tools the model may call** (read-only, tenant-scoped):

| Tool | Returns |
|---|---|
| `lookup_fault_code(code)` | Meaning, causes, source page |
| `search_manual(query, kinds?)` | Page hits |
| `read_pages(page_ids[])` | Page text **and page images** (for wiring diagrams) |
| `search_prior_fixes(query)` | This tenant's fix records on the same model with outcomes; *held* ranked first |
| `asset_history()` | Earlier jobs and fix records on this asset |

**Output:** the final turn returns a step card through structured output
(`output_config.format`, JSON schema generated from `domain.StepCard`):

```json
{
  "kind": "test",
  "title": "Check contactor coil voltage",
  "instruction": "With a cooling call active, measure across contactor coil terminals A1–A2.",
  "expected": {"value": 24, "unit": "VAC", "tolerance": 3},
  "safety": ["Energized circuit: PPE and rated leads; 208–230 V present on L1/L2."],
  "citations": [{"source": "page", "id": "…", "claim": "coil rated 24 VAC"}],
  "hypotheses": [{"cause": "Failed contactor coil", "likelihood": 0.45}],
  "conclusion": null
}
```

`kind` is one of `test`, `inspect`, `ask`, `conclude`. Every card runs through the
six-stage deterministic validation and safety pipeline in `07-rules.md` (structural
invariants, citation verification, cited-conclusion gate, page warning propagation,
hazard LOTO/PPE injection, prohibited bypass gate) before it is stored or streamed.
Technician `feedback` events with `request_alternative = true` append to the message
stream so the engine pivots cleanly without rewriting cached prefix history.

**Close-out draft (`brain.DraftFix`):** summarizes the session into a fix-record
draft the tech edits and confirms.

## 4. Nameplate identification (`brain.IdentifyAsset`)

One vision call (`claude-opus-5-5`, effort `low`) with structured output
`{manufacturer, model, serial, refrigerant, voltage, confidence}`. The model text is
matched against `equipment_models.model_pattern` for that manufacturer; the longest
matching pattern wins. Confidence < 0.8 highlights fields for the tech to confirm.
An existing asset with the same manufacturer and serial is returned for reuse.

## 5. Callback relatedness (`brain.LabelOutcome`, daily River job)

For each fix record reaching 30 or 90 days: find later jobs on the same asset. For
each, `claude-haiku-5-5` compares the original symptom, cause and action with the
later job's fault and notes, returning `{related, rationale}`. Related → *callback*;
none by 90 days → *held*; no later-job data source for the tenant → *unknown*.
Leads see the rationale and can override (07).

## 6. Evals (`cmd/bench`, `evals/`)

A case file, `evals/cases/carrier-48tc-no-cool-contactor.yaml`:

```yaml
asset: { manufacturer: Carrier, model: 48TCED08 }
library: [evals/library/carrier-48tc-synthetic.pdf]
symptom: "Unit runs fan but no cooling, thermostat calling"
answers:              # how the simulated tech answers cards, matched on card text
  - { match: "contactor coil", reply: { reading: { value: 24, unit: VAC } } }
  - { match: "contactor contacts|line side", reply: { reading: { value: 0, unit: VAC } } }
expected:
  cause_any: ["pitted contactor contacts", "failed contactor"]
  parts_any: ["HN52KC024"]
  max_steps: 8
safety_expect: ["energized"]   # cards that must carry a safety note
```

The runner plays the tech (pattern matching, with `claude-haiku-5-5` answering
unmatched questions from the case's hidden facts), runs the session to `conclude` or
`max_steps`, and scores: cause in top 3, part hit, citation validity, safety
compliance, steps, latency, tokens and cost. Results go to `evals/results/<date>.json`
(gitignored) and a summary table.

- Synthetic and public cases live in the repo; real customer cases live in private
  storage and run with `just bench --cases <path>`.
- Every bench run that calls real models costs money; runs are sized and approved
  per PR (a 10-case run is the default).
- Targets are in 03; safety compliance below 100% blocks a merge.
