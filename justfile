# DuctDelta development commands. Run `just` to list them.

golangci_version := "v1.64.8"

default:
    @just --list

# Start the local PostgreSQL 18 cluster (Unix socket only, under .dev/pg).
db-up:
    scripts/dev-db.sh up

# Stop the local cluster.
db-down:
    scripts/dev-db.sh down

# Run the HTTP server.
dev:
    go run ./cmd/server

# Apply the release migrations as the owner.
migrate:
    go run ./cmd/admin migrate up

# Start the River worker with the runtime role.
worker:
    go run ./cmd/worker

# Regenerate the SQL bindings, HTML templates, and schema snapshot.
gen:
    test "$(sqlc version)" = "v1.31.1"
    sqlc generate
    go run github.com/a-h/templ/cmd/templ@v0.3.1118 generate
    design/tools/generate-schema.sh

# The required checks for Go changes.
check:
    test -z "$(gofmt -l .)" || (gofmt -l . && echo "gofmt: files above need formatting" && exit 1)
    go vet ./...
    golangci-lint run ./...
    DUCTDELTA_REQUIRE_POSTGRES=1 go test ./...
    go tool govulncheck ./...

# Run the ten synthetic diagnosis cases against their acceptance criteria.
@bench *args:
    ./scripts/bench.sh {{args}}

# Exercise live model accuracy using the operator's configured per-run spending limit.
bench-live:
    DUCTDELTA_RUN_LIVE_BENCH=1 go test -count=1 -v ./cmd/bench -run '^TestLiveBenchmark$'

# Ingest one synthetic PDF with real Haiku and Voyage credentials.
ingest-live:
    DUCTDELTA_RUN_LIVE_INGEST=1 DUCTDELTA_REQUIRE_POSTGRES=1 go test -count=1 -v ./internal/store -run '^TestLiveManualIngest$'

# Run synthetic traffic against three release servers and two workers.
loadtest profile="smoke":
    ./loadtest/run.sh {{profile}}

# Exercise multipart export and verified owner download with local S3 storage.
export-drill:
    uv run --offline --no-project --with 'moto[server]==5.2.7' python scripts/export-drill.py

# Restore a disposable synthetic PostgreSQL backup and run service checks.
restore-drill:
    scripts/restore-drill.sh

# Replay a synthetic physical backup to a chosen commit boundary without its primary.
pitr-drill:
    DUCTDELTA_REQUIRE_POSTGRES=1 go test -tags smoke ./internal/store -run '^TestPointInTimeRestoreDrill$' -v -count=1

# Run axe and keyboard checks with Chromium, Playwright and AXE_CORE_JS.
accessibility:
    DUCTDELTA_REQUIRE_POSTGRES=1 go test -tags browser ./cmd/server -run '^TestWorkspaceAccessibility$' -count=1 -v

# Exercise the release image, worker and owner CLI against a private PostgreSQL socket.
container-smoke:
    docker build --pull --no-cache-filter runtime -t ductdelta-backend:local .
    DUCTDELTA_TEST_IMAGE=ductdelta-backend:local DUCTDELTA_REQUIRE_POSTGRES=1 go test -tags smoke ./cmd/server -run '^TestReleaseImage$' -v -count=1

# Roll the server and worker forward and back using two existing local images.
rollout-drill $previous $candidate="ductdelta-backend:local":
    DUCTDELTA_PREVIOUS_IMAGE="${previous:?supply the previous local image}" DUCTDELTA_TEST_IMAGE="${candidate:?supply the candidate local image}" DUCTDELTA_REQUIRE_POSTGRES=1 go test -tags smoke ./cmd/server -run '^TestReleaseImageRollback$' -v -count=1

# Format Go code.
fmt:
    gofmt -w .

# Start the Expo dev server.
mobile:
    cd apps/mobile && pnpm start

# The required checks for mobile changes.
mobile-check:
    cd apps/mobile && pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test

# Drive a field day through the mobile web build with Chromium, Playwright, Pillow and AXE_CORE_JS.
mobile-e2e:
    cd apps/mobile && pnpm exec expo export --platform web --output-dir dist
    MOBILE_WEB_DIST="$PWD/apps/mobile/dist" DUCTDELTA_REQUIRE_POSTGRES=1 go test -tags browser ./cmd/server -run '^Test(MobileFieldFlow|FieldToOfficeFlow)$' -count=1 -v -timeout 18m

# Run native Python, Swift and Android tests, build the debug APK and run Android lint.
native-check:
    python3 -m unittest discover -s apps/native/checks
    cd apps/native/ios && swift test
    cd apps/native/android && ./gradlew testDebugUnitTest assembleDebug lintDebug

# Run all or selected native cases (e.g. ios-help android-report) against a disposable local API.
[positional-arguments]
native-live *cases:
    python3 apps/native/checks/live.py "$@"

# Build unsigned packages and inspect embedded resources, app IDs and version settings.
native-android-release-check:
    apps/native/checks/android_release.sh

native-ios-release-check:
    apps/native/checks/ios_release.sh

# Test the iPhone field tour and upgrade on a clean, disposable simulator.
native-ios-ui:
    apps/native/checks/ios.sh

# Build and test on one disposable Android emulator. Clears preview data and changes display settings.
native-android-ui:
    cd apps/native/android && ./gradlew assembleDebug
    serial=$(adb get-serialno) && adb -s "$serial" emu avd name && \
        ANDROID_SERIAL="$serial" apps/native/checks/android.sh

# Run the marketing site at http://127.0.0.1:4321.
site:
    cd apps/site && pnpm dev

# The required checks for marketing site changes.
site-check:
    cd apps/site && pnpm install --frozen-lockfile && pnpm test && pnpm build && node scripts/check-privacy.mjs

# Check the actual public URL before shipping either mobile app.
mobile-privacy-check:
    node apps/site/scripts/check-privacy.mjs --public
