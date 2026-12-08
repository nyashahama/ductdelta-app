#!/usr/bin/env bash
# Run the synthetic diagnosis and the database checks without paid providers.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

test_exit=0
DUCTDELTA_REQUIRE_POSTGRES=1 go test -p 1 -count=1 -v ./cmd/bench ./internal/store \
  -run '^(TestOracle.*|TestSyntheticBenchmarkAllCases|TestBenchmark.*|TestPrivate.*|TestLiveHarnessUsesProductionTenantRetrieval|TestLiveTechnician.*|TestScopedHybridSearchFusesAndWidens|TestScopedVectorCutoffUsesPageIDForTies|TestSearchMatchesExactCosineWithNearTiesAndMissingVectors|TestSearchKeepsWinnerOutsideExactSeedCutoff)$' >&2 || test_exit=$?
report_exit=0
go run ./cmd/bench "$@" || report_exit=$?
if ((report_exit != 0)); then
  exit "$report_exit"
fi
exit "$test_exit"
