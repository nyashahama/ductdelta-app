set working-directory := ".."

# Run the network-free diagnosis benchmark.
@bench *args:
    ./scripts/bench.sh {{args}}

# Requires an approved DUCTDELTA_BENCH_MAX_USD and an Anthropic API key.
bench-live:
    DUCTDELTA_RUN_LIVE_BENCH=1 go test -count=1 -v ./cmd/bench -run '^TestLiveBenchmark$'
