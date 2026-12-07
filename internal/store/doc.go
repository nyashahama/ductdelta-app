// Package store is the only package that runs SQL. It owns migrations, sqlc queries and tenant-scoped transactions that set app.tenant_id for row-level security.
package store
