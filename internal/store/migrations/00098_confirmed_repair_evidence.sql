-- +goose Up
-- An activity signal cannot verify that a particular repair held. Keep
-- scheduled rechecks for late same-unit evidence and every lead decision.
UPDATE fix_records SET outcome='unknown' WHERE outcome='held' AND outcome_source='labeller';
ALTER TABLE fix_records ADD CONSTRAINT held_requires_lead CHECK (outcome<>'held' OR outcome_source='lead');

DROP TRIGGER imports_outcome_evidence ON imports;
-- Keep the signature for the existing jobs trigger. Only actual visits count.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION mark_outcome_evidence(tenant uuid, asset uuid, later_job uuid, evidence_at timestamptz, coverage_outcome text)
RETURNS void LANGUAGE sql SET search_path = pg_catalog AS $$
  UPDATE public.fix_records f SET outcome_recheck_at=evidence_at
  FROM public.tenants t
  WHERE f.tenant_id=tenant AND t.id=f.tenant_id AND f.outcome_source IS DISTINCT FROM 'lead'
    AND (f.outcome_recheck_at IS NULL OR f.outcome_recheck_at>evidence_at)
    AND f.asset_id=asset AND f.job_id<>later_job AND evidence_at>f.confirmed_at
    AND (f.confirmed_at AT TIME ZONE t.time_zone)::date >= (evidence_at AT TIME ZONE t.time_zone)::date-90;
$$;
-- +goose StatementEnd
-- +goose Down
ALTER TABLE fix_records DROP CONSTRAINT held_requires_lead;
CREATE TRIGGER imports_outcome_evidence AFTER INSERT OR UPDATE OF status,finished_at ON imports
  FOR EACH ROW EXECUTE FUNCTION mark_import_outcome_evidence();
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION mark_outcome_evidence(tenant uuid, asset uuid, later_job uuid, evidence_at timestamptz, coverage_outcome text)
RETURNS void LANGUAGE sql SET search_path = pg_catalog AS $$
  UPDATE public.fix_records f SET outcome_recheck_at=evidence_at
  FROM public.tenants t
  WHERE f.tenant_id=tenant AND t.id=f.tenant_id AND f.outcome_source IS DISTINCT FROM 'lead'
    AND (f.outcome_recheck_at IS NULL OR f.outcome_recheck_at>evidence_at)
    AND ((f.asset_id=asset AND f.job_id<>later_job AND evidence_at>f.confirmed_at
          AND (f.confirmed_at AT TIME ZONE t.time_zone)::date >= (evidence_at AT TIME ZONE t.time_zone)::date-90)
      OR (f.outcome=coverage_outcome AND f.outcome IN ('unknown','held')
          AND (f.confirmed_at AT TIME ZONE t.time_zone)::date <= (evidence_at AT TIME ZONE t.time_zone)::date-60));
$$;
-- +goose StatementEnd
