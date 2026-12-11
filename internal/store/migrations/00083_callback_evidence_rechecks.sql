-- +goose Up
ALTER TABLE fix_records ADD COLUMN outcome_recheck_at timestamptz;
CREATE INDEX fix_records_outcome_recheck ON fix_records (outcome_recheck_at)
  WHERE outcome_recheck_at IS NOT NULL AND outcome_source IS DISTINCT FROM 'lead';
CREATE INDEX fix_records_coverage_outcome ON fix_records (tenant_id, confirmed_at) WHERE outcome IN ('unknown','held');
CREATE INDEX jobs_outcome_coverage ON jobs (tenant_id, opened_at) WHERE status <> 'cancelled';
CREATE INDEX callback_claims_later_job ON callback_claims (tenant_id, later_job_id);
CREATE INDEX callbacks_later_job ON callbacks (tenant_id, later_job_id) WHERE decided_by = 'labeller';
CREATE INDEX imports_completed_job_coverage ON imports (tenant_id, finished_at)
  WHERE kind = 'jobs' AND mode = 'apply' AND status = 'done';

-- Reconcile only published outcomes whose evidence may change the result.
-- The regular worker reuses prior classifications and handles provider work.
UPDATE fix_records f SET outcome_recheck_at=now()
FROM tenants t
WHERE t.id=f.tenant_id AND f.outcome_source='labeller' AND f.outcome IN ('held','unknown')
  AND (
    EXISTS (
      SELECT FROM jobs j
      WHERE j.tenant_id=f.tenant_id AND j.asset_id=f.asset_id AND j.id<>f.job_id AND j.status<>'cancelled'
        AND j.opened_at>f.confirmed_at AND j.opened_at<=now()
        AND (j.opened_at AT TIME ZONE t.time_zone)::date <= (f.confirmed_at AT TIME ZONE t.time_zone)::date+90
        AND NOT EXISTS (SELECT FROM callbacks c WHERE c.fix_record_id=f.id AND c.later_job_id=j.id)
    ) OR (f.outcome='unknown' AND (
      EXISTS (SELECT FROM callbacks c WHERE c.fix_record_id=f.id AND NOT c.related)
      OR EXISTS (
        SELECT FROM jobs j WHERE j.tenant_id=f.tenant_id AND j.status<>'cancelled' AND j.opened_at<=now()
          AND (j.opened_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date+60
      ) OR EXISTS (
        SELECT FROM imports i WHERE i.tenant_id=f.tenant_id AND i.kind='jobs' AND i.mode='apply' AND i.status='done'
          AND i.finished_at<=now()
          AND (i.finished_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date+60
      )
    ))
  );

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_outcome_labels(check_at timestamptz)
RETURNS TABLE (tenant_id uuid, fix_record_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT f.tenant_id, f.id FROM public.fix_records f JOIN public.tenants t ON t.id=f.tenant_id
  WHERE t.status='active' AND f.outcome_source IS DISTINCT FROM 'lead'
    AND (f.confirmed_at AT TIME ZONE t.time_zone)::date <= (check_at AT TIME ZONE t.time_zone)::date - 30
    AND (f.outcome_recheck_at<=check_at OR (f.outcome='pending' AND
      (f.outcome_checked_at IS NULL OR (f.outcome_checked_at AT TIME ZONE t.time_zone)::date < (check_at AT TIME ZONE t.time_zone)::date)))
  ORDER BY COALESCE(f.outcome_recheck_at,f.outcome_checked_at) NULLS FIRST, f.confirmed_at, f.id LIMIT 200;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION mark_outcome_evidence(tenant uuid, asset uuid, later_job uuid, evidence_at timestamptz, coverage_outcome text)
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
REVOKE ALL ON FUNCTION mark_outcome_evidence(uuid,uuid,uuid,timestamptz,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mark_outcome_evidence(uuid,uuid,uuid,timestamptz,text) TO ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION mark_job_outcome_evidence() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF ROW(OLD.asset_id,OLD.opened_at,OLD.status='cancelled',left(coalesce(OLD.reported_fault,''),1000))
         IS NOT DISTINCT FROM ROW(NEW.asset_id,NEW.opened_at,NEW.status='cancelled',left(coalesce(NEW.reported_fault,''),1000)) THEN
      RETURN NEW;
    END IF;
    IF OLD.status<>'cancelled' THEN
      -- Changing the job's availability can also remove tenant-wide coverage.
      PERFORM public.mark_outcome_evidence(OLD.tenant_id,OLD.asset_id,OLD.id,OLD.opened_at,
        CASE WHEN NEW.status='cancelled' OR NEW.opened_at<>OLD.opened_at THEN 'held' END);
    END IF;
  END IF;
  IF NEW.status<>'cancelled' THEN
    PERFORM public.mark_outcome_evidence(NEW.tenant_id,NEW.asset_id,NEW.id,NEW.opened_at,'unknown');
  END IF;
  IF TG_OP='UPDATE' THEN
    -- Lock fixes before claims, matching the worker's lock order.
    PERFORM f.id FROM public.fix_records f
      WHERE f.tenant_id=NEW.tenant_id AND f.outcome_source IS DISTINCT FROM 'lead' AND f.id IN (
        SELECT c.fix_record_id FROM public.callback_claims c WHERE c.tenant_id=NEW.tenant_id AND c.later_job_id=NEW.id
        UNION
        SELECT c.fix_record_id FROM public.callbacks c WHERE c.tenant_id=NEW.tenant_id AND c.later_job_id=NEW.id AND c.decided_by='labeller')
      ORDER BY f.id FOR NO KEY UPDATE;
    DELETE FROM public.callback_claims c USING public.fix_records f
      WHERE f.id=c.fix_record_id AND c.tenant_id=NEW.tenant_id AND c.later_job_id=NEW.id AND f.outcome_source IS DISTINCT FROM 'lead';
    DELETE FROM public.callbacks c USING public.fix_records f
      WHERE f.id=c.fix_record_id AND c.tenant_id=NEW.tenant_id AND c.later_job_id=NEW.id AND c.decided_by='labeller' AND f.outcome_source IS DISTINCT FROM 'lead';
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER jobs_outcome_evidence AFTER INSERT OR UPDATE OF asset_id,opened_at,status,reported_fault ON jobs
  FOR EACH ROW EXECUTE FUNCTION mark_job_outcome_evidence();

-- +goose StatementBegin
CREATE FUNCTION mark_import_outcome_evidence() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.kind='jobs' AND NEW.mode='apply' AND NEW.status='done' AND NEW.finished_at IS NOT NULL THEN
    PERFORM public.mark_outcome_evidence(NEW.tenant_id,NULL,NULL,NEW.finished_at,'unknown');
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER imports_outcome_evidence AFTER INSERT OR UPDATE OF status,finished_at ON imports
  FOR EACH ROW EXECUTE FUNCTION mark_import_outcome_evidence();
-- +goose Down
DROP TRIGGER imports_outcome_evidence ON imports;
DROP FUNCTION mark_import_outcome_evidence();
DROP TRIGGER jobs_outcome_evidence ON jobs;
DROP FUNCTION mark_job_outcome_evidence();
DROP FUNCTION mark_outcome_evidence(uuid,uuid,uuid,timestamptz,text);
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_outcome_labels(check_at timestamptz)
RETURNS TABLE (tenant_id uuid, fix_record_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT f.tenant_id, f.id FROM public.fix_records f JOIN public.tenants t ON t.id=f.tenant_id
  WHERE t.status='active' AND f.outcome='pending' AND f.outcome_source IS NULL
    AND (f.confirmed_at AT TIME ZONE t.time_zone)::date <= (check_at AT TIME ZONE t.time_zone)::date - 30
    AND (f.outcome_checked_at IS NULL OR
      (f.outcome_checked_at AT TIME ZONE t.time_zone)::date < (check_at AT TIME ZONE t.time_zone)::date)
  ORDER BY f.outcome_checked_at ASC NULLS FIRST, f.confirmed_at, f.id LIMIT 200;
$$;
-- +goose StatementEnd
DROP INDEX imports_completed_job_coverage;
DROP INDEX callbacks_later_job;
DROP INDEX callback_claims_later_job;
DROP INDEX jobs_outcome_coverage;
DROP INDEX fix_records_coverage_outcome;
DROP INDEX fix_records_outcome_recheck;
ALTER TABLE fix_records DROP COLUMN outcome_recheck_at;
