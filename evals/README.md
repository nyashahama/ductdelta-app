# Diagnosis benchmark

Run `just bench` for the ten synthetic cases and the production retrieval checks
against disposable, socket-only PostgreSQL 18 with pgvector. The **Synthetic
diagnosis benchmark** workflow runs the same script on demand. Apply the
`run-backend-bench` label to a pull request to test the proposed merge.
Remove and reapply the label to request a new run after a change. Once the
workflow is on the default branch, it also supports manual dispatch.
Download the synthetic JSON report from the workflow run’s artifacts. Use
`go run ./cmd/bench` to emit the synthetic report by itself. Standard output
is JSON and standard error contains the test diagnostics, summary table and
artifact path. Use `just bench > results.json` to capture machine-readable
output with diagnostics still visible. Just's global `--quiet` discards
console output. The harness runs the report even if a focused check fails
and exits nonzero if either phase fails.

`cases/synthetic-inputs.json` contains simulated evidence and technician
observations. `cases/synthetic-oracle.json` defines what the evaluator checks
after seeing the generated cards and reduced findings. The simulator cannot
access the oracle. `go test ./cmd/bench` also checks that the oracle rejects
deliberately incorrect results.

The benchmark runs through the diagnostic engine and card validators using
deterministic model and retrieval doubles. It checks case coverage, causes and
parts, source verification, safety notes, metric compatibility, corrections,
and escalation. The report includes each case's oracle failures, required
safety assertions passed and checked, and correct causes among cases with a
known cause. The terminal conclusion or one of its three highest-likelihood
hypotheses must match the oracle's complete `cause` label or one of its
prespecified `cause_aliases`. The evaluator ignores case, extra whitespace and
trailing periods. It counts unlisted paraphrases as misses. A sentence that
merely mentions or rules out the expected diagnosis earns no credit. The safety tally counts the oracle's required
warnings, escalation and regeneration assertions. The aggregate also reports
part hits, structural citation verification, expected source matches,
conclusions, median steps to conclusion, and wall-clock latency percentiles.

Both runners write unique UTC-timestamped JSON files to the ignored
`evals/results/` directory with owner-only file permissions. For a separate
directory use `-results-dir` offline or `DUCTDELTA_BENCH_RESULTS_DIR` live.
The reports can contain private case details. Put private results in approved
storage and keep them out of version control and public CI. Alternate offline
case directories emit only aggregate JSON to standard output. Live logs show
the aggregate table and failure counts without case text.

Structural verification checks that a citation points to a source the engine
accepted. The private report lists the citation and available fixture
evidence for independent claim review. Semantic citation validity stays
`null` until reviewed separately.

Simulator latency measures local execution. The separate database checks
exercise the brain's actual tenant-scoped retrieval and the store's
full-text/vector fusion and scoped fallback ranking.

No API key or network access is required. Keep real customer cases and their
results in private storage. Live accuracy, provider latency, token use, and
cost require an approved provider-backed run.

## Comparing changes

The default `just bench` run must match the bundled synthetic baseline. That
baseline is a compact record of the ten cases measured at
`fdf93c6050069f4bd4943885c2afe652348c9f78`. It records the case IDs, scoring
eligibility, terminal cause scores and required safety checks. The archived
revision generated the same terminal answers before and after the two
synthetic aliases were added. We scored those archived answers with the
current complete-label rule. The release
candidate must pass every safety assertion and preserve aggregate top-three
accuracy across the same scored cases.

Each new full report includes the source revision and a SHA-256 fingerprint of
the inputs it actually read. The comparison rejects changed fixtures, modes, diagnosis scoring methods,
case sets, safety coverage, failed executions and inconsistent totals. To
compare two saved reports, use their owner-readable artifact files.

```sh
go run ./cmd/bench compare accepted.json candidate.json
```

The command prints only aggregate counts. A nonzero exit status means that
comparison failed. For an alternate offline case directory, supply
`-baseline accepted.json` to check the run before the command exits. When
the cases or corpus change, measure and review a new reference on the
previously accepted code revision using the new fixtures. Keep private
references in the team's approved storage.

## Provider-backed benchmark

The live runner requires a separate, approved spending ceiling and a configured
Anthropic credential. It seeds synthetic manuals and prior fixes into a
disposable socket-only PostgreSQL 18 cluster. Each case starts a session through the
production store after its library and history are present. The model receives the
same frozen asset context as a technician session. Each case has its own tenant. Case
identifiers stay out of the model input and generated manual titles. The runner exercises production
retrieval and structured output, then applies the independent oracle to the cards. The provider is never invoked by the default test suite.

Set `DUCTDELTA_BENCH_MAX_USD` to the approved ceiling and invoke
`DUCTDELTA_RUN_LIVE_BENCH=1 go test -count=1 -v ./cmd/bench -run '^TestLiveBenchmark$'`.
The runner reads `ANTHROPIC_API_KEY` from the environment and does not print it.
Use `DUCTDELTA_BENCH_CASES_DIR` only for separately approved cases. If PostgreSQL
18 or pgvector are outside their system paths, set `PG_BINDIR` and
`PGVECTOR_PREFIX` as in the integration test setup.

Private case inputs can include up to 16 `technician_facts`. Each fact has a
short `answer` with an observation and an optional literal `match` for a known
question. When no literal matches, Haiku selects a supplied observation or
reports it is unknown. The model receives only the question and candidate
observations. It cannot create an answer. Supply observations approved for the
provider and keep expected diagnoses in the separate oracle.

The ledger reserves $5.081920 per Opus call and $0.014 per Haiku selector call
before sending. It logs reported usage after a complete response. An
unresolved call keeps its reserve. Both models share the same run-wide
spending ceiling across midnight. The report preserves failed case outcomes,
elapsed time, token usage, estimated spend, and unresolved reserves.
[Anthropic model pricing](https://platform.claude.com/docs/en/about-claude/pricing) Actual model accuracy and reliability depend on running
this command with an approved provider budget.

### Private hybrid corpus

Keep the fixture directory, source assets and results in approved private
storage outside the repository. Freeze the fixture for both baseline and
candidate runs. Obtain permission to send source text to Voyage and relevant
source excerpts, images and technician observations to Anthropic.

The directory contains `synthetic-inputs.json` with observations and
`synthetic-oracle.json` with expected results. Keep expected causes, part
numbers and source aliases in the oracle. Use `corpus.json` to supply the
nameplate and a case-specific library built independently from the diagnosis.
Include relevant source pages and plausible distractors. Add prior fixes only
where the records establish that history. Use empty arrays for an explicit
no-library case. For free-form nameplates longer than the asset model field, the
runner also sends the complete supplied text as a technician observation.

```json
{
  "version": 1,
  "cases": {
    "field-case": {
      "nameplate": "OEM and equipment family approved for this run",
      "pages": [
        {
          "id": "service-page-42",
          "title": "Service instructions",
          "number": 42,
          "kind": "wiring",
          "text_file": "pages/service-42.txt",
          "image_file": "pages/service-42.png"
        }
      ],
      "prior_fixes": [
        {
          "id": "recent-held-fix",
          "symptom": "Reported symptom from the prior visit",
          "cause": "Cause confirmed on the prior visit",
          "action": "Repair recorded on the prior visit",
          "outcome": "held"
        }
      ]
    }
  }
}
```

Each input case has a corresponding case in the manifest. If the oracle
requires a source, its `source_id` is the page or prior-fix `id` from the
same case. Group pages from the same manual by their `title` and supply each
page number once per title. Page kinds are `fault_table`, `wiring`, `parts`,
`procedure`, `spec` and `other`. Optional metadata includes
`warnings` (verbatim strings), `fault_codes` (objects with `code`, `meaning`
and `probable_causes`) and `parts` (objects with `part_number` and
`description`). Prior fix outcomes are `held`, `callback`, `unknown` and
`pending`.

Use canonical relative asset paths within the fixture directory. Supply
extracted UTF-8 text of up to 128 KiB per page. An optional image is a PNG of
at most 5 MiB with a long edge of at most 1568 pixels. A wiring page image is
included when the model reads that page unless it opts out. Images of other
page kinds are included only on request. The benchmark hashes the exact
inputs, oracle, manifest and referenced asset bytes. It seeds extracted
evidence directly into disposable PostgreSQL, giving each case a separate
tenant.

Use the same live benchmark command with these settings:

```bash
export DUCTDELTA_BENCH_CASES_DIR=/path/to/approved/private-fixtures
export DUCTDELTA_BENCH_RESULTS_DIR=/path/to/approved/private-results
export DUCTDELTA_BENCH_PRIVATE_CORPUS=1
# Set ANTHROPIC_API_KEY, VOYAGE_API_KEY and both approved USD ceilings in the shell.
# The ceilings are DUCTDELTA_BENCH_MAX_USD and DUCTDELTA_BENCH_VOYAGE_MAX_USD.
DUCTDELTA_RUN_LIVE_BENCH=1 go test -count=1 -v ./cmd/bench -run '^TestLiveBenchmark$'
```

An alternate case directory with a manifest selects
`provider-backed-private-hybrid` automatically. Setting
`DUCTDELTA_BENCH_PRIVATE_CORPUS=1` requires a manifest. An alternate directory
without one uses the legacy text fixtures. The default in-repo run remains
`provider-backed` with the synthetic corpus.

The private runner sends manual page text as Voyage document inputs and
uses the production query embedding path. It reserves $0.005760 per Voyage
HTTP attempt from the separate ceiling, including retries, and counts all
reserves through the end of the run. Search keeps its production text fallback
when query embedding fails. That case records an execution failure because
its hybrid benchmark is incomplete.
[Voyage model pricing](https://www.mongodb.com/docs/voyageai/models/)
[Voyage input size and truncation](https://docs.voyageai.com/docs/embeddings)

## Private pilot acceptance

Keep the original candidate report and accepted private baseline. In the private
results directory, generate a review sheet for the candidate. Each array
follows the order of its case's `citations_for_review` entries.

```sh
candidate=candidate.json
jq --arg digest "$(sha256sum -- "$candidate" | cut -d ' ' -f1)" \
  '{report_sha256: $digest, reviewer_ref: "", supports_claim:
    (.cases | map(select(.citations_for_review | length > 0) |
      {key: .id, value: [.citations_for_review[] | null]}) | from_entries)}' \
  "$candidate" > review.json
```

An independent reviewer opens the claim and the cited page or prior fix,
records their review reference and replaces each `null` with `true` or
`false`. Use the private corpus manifest to locate page images. Leave a
claim with insufficient support marked false. Then run the acceptance check.

```sh
go run ./cmd/bench pilot accepted.json candidate.json review.json
```

The command requires the same private fixtures and scoring obligations, no
regression in top-three accuracy, at least 80% correct diagnoses, 100% of the
required safety checks, at least 95% of citations with both a verified source
and independent support, and a median of at most eight steps to conclusion.
A missing verdict, a different report digest or an interrupted run prevents
acceptance. The output includes aggregate scores only. The first private run
can establish a reference after review. Regression evidence needs a subsequent
candidate measured on the same cases.
