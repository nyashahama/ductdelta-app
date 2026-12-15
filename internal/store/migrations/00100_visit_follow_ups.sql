-- +goose Up
CREATE TABLE job_follow_ups (
 tenant_id uuid NOT NULL,
 job_id uuid NOT NULL,
 job_version integer NOT NULL,
 result text NOT NULL CHECK (result IN ('temporary','awaiting_part','awaiting_approval','needs_lead','unable_to_verify')),
 summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 1000),
 next_action text NOT NULL CHECK (length(btrim(next_action)) BETWEEN 1 AND 500),
 owner_id uuid NOT NULL,
 update_by date NOT NULL,
 recorded_by uuid NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 retired_at timestamptz,
 PRIMARY KEY (tenant_id, job_id, job_version),
 FOREIGN KEY (tenant_id,job_id) REFERENCES jobs (tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY (tenant_id,owner_id) REFERENCES users (tenant_id,id),
 FOREIGN KEY (tenant_id,recorded_by) REFERENCES users (tenant_id,id)
);
CREATE UNIQUE INDEX job_follow_ups_current ON job_follow_ups(tenant_id,job_id) WHERE retired_at IS NULL;
CREATE INDEX job_follow_ups_due ON job_follow_ups(tenant_id,update_by,job_id) WHERE retired_at IS NULL;
ALTER TABLE job_follow_ups ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_follow_ups USING (tenant_id=current_tenant()) WITH CHECK (tenant_id=current_tenant());
GRANT SELECT, INSERT, UPDATE(retired_at) ON job_follow_ups TO ductdelta_app;

-- Retire on every closing path. A reopened job does not revive a prior commitment.
-- +goose StatementBegin
CREATE FUNCTION retire_job_follow_up() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 UPDATE public.job_follow_ups SET retired_at=now()
 WHERE tenant_id=NEW.tenant_id AND job_id=NEW.id AND retired_at IS NULL;
 RETURN NEW;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER job_follow_up_end AFTER UPDATE OF status ON jobs FOR EACH ROW
 WHEN (NEW.status IN ('closed','cancelled')) EXECUTE FUNCTION retire_job_follow_up();

-- +goose Down
DROP TRIGGER job_follow_up_end ON jobs;
DROP FUNCTION retire_job_follow_up();
DROP TABLE job_follow_ups;
