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
