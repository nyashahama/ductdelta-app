# DuctDelta development commands. Run `just` to list them.
# Recipes for later milestones (gen, bench, loadtest, restore-drill) are added with them.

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

# The required checks for Go changes.
check:
    test -z "$(gofmt -l .)" || (gofmt -l . && echo "gofmt: files above need formatting" && exit 1)
    go vet ./...
    golangci-lint run ./...
    go test ./...
    go tool govulncheck ./...

# Format Go code.
fmt:
    gofmt -w .

# Start the Expo dev server.
mobile:
    cd apps/mobile && pnpm start

# The required checks for mobile changes.
mobile-check:
    cd apps/mobile && pnpm install --frozen-lockfile && pnpm typecheck

# Run the marketing site at http://127.0.0.1:4321.
site:
    cd apps/site && pnpm dev

# The required checks for marketing site changes.
site-check:
    cd apps/site && pnpm install --frozen-lockfile && pnpm test && pnpm build
