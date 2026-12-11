-- +goose Up
-- A later job could have been cancelled or moved before evidence tracking began.
-- Discard its machine decision and let the worker resolve the original fix again.
WITH withdrawn AS (
  DELETE FROM callbacks c USING fix_records f, jobs j, tenants t
  WHERE f.id=c.fix_record_id AND j.id=c.later_job_id AND t.id=f.tenant_id
    AND c.decided_by='labeller' AND f.outcome_source IS DISTINCT FROM 'lead'
    AND (j.status='cancelled' OR j.asset_id IS DISTINCT FROM f.asset_id OR j.id=f.job_id
      OR j.opened_at<=f.confirmed_at OR j.opened_at>now()
      OR (j.opened_at AT TIME ZONE t.time_zone)::date > (f.confirmed_at AT TIME ZONE t.time_zone)::date+90)
  RETURNING c.fix_record_id
)
UPDATE fix_records SET outcome_recheck_at=now() WHERE id IN (SELECT fix_record_id FROM withdrawn);

-- Old held labels could also depend entirely on another asset's cancelled job.
UPDATE fix_records f SET outcome_recheck_at=now() FROM tenants t
WHERE t.id=f.tenant_id AND f.outcome='held' AND f.outcome_source='labeller'
  AND f.outcome_recheck_at IS NULL
  AND NOT EXISTS (SELECT FROM callbacks c WHERE c.fix_record_id=f.id)
  AND NOT EXISTS (
    SELECT FROM jobs j WHERE j.tenant_id=f.tenant_id AND j.status<>'cancelled' AND j.opened_at<=now()
      AND (j.opened_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date+60
  ) AND NOT EXISTS (
    SELECT FROM imports i WHERE i.tenant_id=f.tenant_id AND i.kind='jobs' AND i.mode='apply' AND i.status='done'
      AND i.finished_at<=now() AND (i.finished_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date+60
  );

-- +goose StatementBegin
CREATE FUNCTION invalidate_corrected_callback_source() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM public.callback_claims WHERE tenant_id=OLD.tenant_id AND fix_record_id=OLD.id;
  DELETE FROM public.callbacks WHERE tenant_id=OLD.tenant_id AND fix_record_id=OLD.id AND decided_by='labeller';
  NEW.outcome_recheck_at := LEAST(NEW.outcome_recheck_at, now());
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER fix_records_callback_source BEFORE UPDATE OF symptom,root_cause,action ON fix_records
  FOR EACH ROW WHEN (NEW.outcome_source IS DISTINCT FROM 'lead' AND
    ROW(left(OLD.symptom,1000),left(OLD.root_cause,500),left(OLD.action,1000)) IS DISTINCT FROM
    ROW(left(NEW.symptom,1000),left(NEW.root_cause,500),left(NEW.action,1000)))
  EXECUTE FUNCTION invalidate_corrected_callback_source();
-- +goose Down
DROP TRIGGER fix_records_callback_source ON fix_records;
DROP FUNCTION invalidate_corrected_callback_source();
