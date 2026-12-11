-- +goose Up
CREATE TABLE callback_claims (
  tenant_id uuid NOT NULL,
  fix_record_id uuid NOT NULL,
  later_job_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (fix_record_id, later_job_id),
  FOREIGN KEY (tenant_id, fix_record_id) REFERENCES fix_records (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, later_job_id) REFERENCES jobs (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE callback_claims ENABLE ROW LEVEL SECURITY;
CREATE POLICY callback_claims_tenant ON callback_claims
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON callback_claims TO ductdelta_app;

CREATE FUNCTION due_outcome_labels(check_at timestamptz)
RETURNS TABLE (tenant_id uuid, fix_record_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT f.tenant_id, f.id
    FROM public.fix_records f JOIN public.tenants t ON t.id = f.tenant_id
   WHERE t.status = 'active' AND f.outcome = 'pending' AND f.outcome_source IS NULL
     AND (f.confirmed_at AT TIME ZONE t.time_zone)::date <= (check_at AT TIME ZONE t.time_zone)::date - 30
     AND (f.outcome_checked_at IS NULL OR
          (f.outcome_checked_at AT TIME ZONE t.time_zone)::date < (check_at AT TIME ZONE t.time_zone)::date)
   ORDER BY f.outcome_checked_at ASC NULLS FIRST, f.confirmed_at, f.id
   LIMIT 200
$$;
REVOKE ALL ON FUNCTION due_outcome_labels(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_outcome_labels(timestamptz) TO ductdelta_app;

-- +goose Down
DROP FUNCTION due_outcome_labels(timestamptz);
DROP TABLE callback_claims;
