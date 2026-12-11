-- +goose Up
CREATE FUNCTION diagnosis_sweep_candidates(idle boolean)
RETURNS TABLE (tenant_id uuid, session_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT s.tenant_id, s.id
    FROM public.sessions s JOIN public.tenants t ON t.id = s.tenant_id
   WHERE t.status = 'active'
     AND CASE WHEN idle THEN
       s.status IN ('active', 'concluded') AND s.last_activity_at < now() - interval '7 days'
     ELSE s.status = 'active' AND s.pending_step_lease_until <= now()
     END
   ORDER BY CASE WHEN idle THEN s.last_activity_at ELSE s.pending_step_lease_until END, s.id
   LIMIT 50
$$;
REVOKE ALL ON FUNCTION diagnosis_sweep_candidates(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION diagnosis_sweep_candidates(boolean) TO ductdelta_app;

-- +goose Down
DROP FUNCTION diagnosis_sweep_candidates(boolean);
