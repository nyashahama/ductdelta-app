-- +goose Up

-- A manual retry must get its own River uniqueness key even while the
-- previous attempt's terminal state is being acknowledged.
ALTER TABLE documents ADD COLUMN ingest_generation integer NOT NULL DEFAULT 1 CHECK (ingest_generation > 0);
ALTER TABLE pages ADD COLUMN ingest_generation integer NOT NULL DEFAULT 1 CHECK (ingest_generation > 0);
