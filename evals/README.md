# Diagnosis benchmark

Run the ten synthetic cases with `go run ./cmd/bench`. The local Just recipe is
`just --justfile scripts/bench.just bench`. The **Synthetic diagnosis benchmark**
workflow runs the same suite on demand.

`cases/synthetic-inputs.json` contains simulated evidence and technician
observations. `cases/synthetic-oracle.json` defines what the evaluator checks
after seeing the generated cards and reduced findings. The simulator cannot
access the oracle. `go test ./cmd/bench` also checks that the oracle rejects
deliberately incorrect results.

The benchmark runs through the diagnostic engine and card validators using
deterministic model and retrieval doubles. It checks case coverage, causes and
parts, source verification, safety notes, metric compatibility, corrections,
and escalation. Its latency is local simulator latency. Actual retrieval
ranking is verified separately against disposable PostgreSQL.

No API key or network access is required. Keep real customer cases and their
results in private storage. Live accuracy, provider latency, token use, and
cost require an approved provider-backed run.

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

The ledger reserves at most $5.081920 per Opus call before sending it and logs
reported usage after the response. An unresolved call keeps that amount
reserved. The runner also enforces the stated ceiling across the entire run,
including across midnight. It reports elapsed time, tokens, spending estimates
and oracle failures. Actual model accuracy and reliability depend on running
this command with an approved provider budget.
