-- +goose Up
-- The job report has a separate audience from a lead's private evidence.
CREATE TABLE fix_reviews (
 tenant_id uuid NOT NULL,
 fix_record_id uuid NOT NULL,
 fix_version integer NOT NULL CHECK (fix_version > 0),
 reviewed_by uuid NOT NULL,
 reviewed_at timestamptz NOT NULL DEFAULT now(),
 decision text CHECK (decision IN ('held','callback','unknown')),
 note text NOT NULL CHECK (length(note) <= 2000),
 team_note text NOT NULL CHECK (length(team_note) <= 1000),
 minutes integer CHECK (minutes BETWEEN 0 AND 1440),
 PRIMARY KEY(tenant_id,fix_record_id,fix_version),
 FOREIGN KEY (tenant_id,fix_record_id) REFERENCES fix_records(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY (tenant_id,reviewed_by) REFERENCES users(tenant_id,id),
 CHECK (decision IS NULL OR length(btrim(note))>0)
);
ALTER TABLE fix_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fix_reviews USING (tenant_id=current_tenant()) WITH CHECK (tenant_id=current_tenant());
GRANT SELECT, INSERT ON fix_reviews TO ductdelta_app;
-- +goose Down
DROP TABLE fix_reviews;
