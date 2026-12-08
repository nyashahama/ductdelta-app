# Diagnosis benchmark

Run `just bench` for the ten synthetic cases and the production retrieval checks
against disposable, socket-only PostgreSQL 18 with pgvector. The **Synthetic
diagnosis benchmark** workflow runs the same command script on demand. Download its synthetic JSON report from the workflow run’s artifacts. Use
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
known cause. The cause must match the terminal conclusion or one of its three
highest-likelihood hypotheses. The safety tally counts the oracle's required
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
eligibility, terminal cause scores and required safety checks. The release
candidate must pass every safety assertion and preserve aggregate top-three
accuracy across the same scored cases.

Each new full report includes the source revision and a SHA-256 fingerprint of
the inputs it actually read. The comparison rejects changed fixtures, modes,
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
disposable socket-only PostgreSQL 18 cluster, runs the production text
retrieval and structured-output paths, and applies the independent oracle to
the resulting cards. The provider is never invoked by the default test suite.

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
