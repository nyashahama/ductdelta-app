-- +goose Up
-- A change of status need not mean the crew went back to the site.
CREATE TABLE job_reopenings (
 tenant_id uuid NOT NULL,
 job_id uuid NOT NULL,
 closed_version integer NOT NULL CHECK (closed_version > 0),
 actor_id uuid NOT NULL,
 occurred_at timestamptz NOT NULL DEFAULT now(),
 kind text NOT NULL CHECK (kind IN ('paperwork','planned','unexpected','same_fault','unknown')),
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
 asset_id uuid,
 fix_record_id uuid,
 PRIMARY KEY (tenant_id,job_id,closed_version),
 FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY (tenant_id,actor_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY (tenant_id,asset_id) REFERENCES assets(tenant_id,id),
 FOREIGN KEY (tenant_id,fix_record_id) REFERENCES fix_records(tenant_id,id) ON DELETE CASCADE,
 CHECK (kind <> 'same_fault' OR fix_record_id IS NOT NULL)
);
ALTER TABLE job_reopenings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_reopenings USING (tenant_id=current_tenant()) WITH CHECK (tenant_id=current_tenant());
GRANT SELECT, INSERT ON job_reopenings TO ductdelta_app;
-- +goose Down
DROP TABLE job_reopenings;
