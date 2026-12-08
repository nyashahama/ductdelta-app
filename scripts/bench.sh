#!/usr/bin/env bash
# Run the synthetic diagnosis and the database checks without paid providers.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

DUCTDELTA_REQUIRE_POSTGRES=1 go test -p 1 -count=1 -v ./cmd/bench ./internal/store \
  -run '^(TestOracle.*|TestSyntheticBenchmarkAllCases|TestBenchmark.*|TestLiveHarnessUsesProductionTenantRetrieval|TestLiveTechnician.*|TestScopedHybridSearchFusesAndWidens|TestScopedVectorCutoffUsesPageIDForTies)$'
go run ./cmd/bench "$@"
