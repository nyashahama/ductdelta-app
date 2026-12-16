package store

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// Prioritize across the full filtered set before applying the page boundary.
// Never infer a callback from a repeated visit, or a passed test from notes.
const reviewQueue = `WITH facts AS (
 SELECT f.id,f.job_id,f.confirmed_at,f.outcome,coalesce(f.outcome_source,'') AS source,
  coalesce(j.external_ref,'') AS ref,s.name AS site,concat_ws(' ',a.manufacturer_text,a.model_text) AS unit,
  coalesce(a.serial,'') AS serial,tech.name AS technician,coalesce(reviewer.name,'') AS reviewer,
  left(f.root_cause,180) AS cause,left(f.action,220) AS action,
  (now() AT TIME ZONE t.time_zone)::date-(f.confirmed_at AT TIME ZONE t.time_zone)::date AS age,
  f.reviewed_at IS NOT NULL AS reviewed,
  coalesce(f.notes LIKE 'Verification: _%' OR f.notes LIKE 'Repair check (step % before, % after.%',false) AS check_note,
  (j.status<>'closed' OR EXISTS(
    SELECT FROM fix_records other WHERE other.asset_id=f.asset_id AND other.id<>f.id
    AND (other.job_id=f.job_id OR (other.confirmed_at<f.confirmed_at AND
        (other.confirmed_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date-90))
  ) OR EXISTS(SELECT FROM callbacks c WHERE c.fix_record_id=f.id)) AS repeat_visit,
  EXISTS(SELECT FROM session_events e WHERE e.session_id=f.session_id AND e.kind='step_card' AND (
   e.payload#>>'{validation,evidence_reviewed}' IS DISTINCT FROM 'true'
   OR e.payload#>>'{validation,unverified_claims}'='true' OR e.payload#>>'{validation,escalation}'='true')) AS withheld,
  EXISTS(SELECT FROM lead_requests r WHERE r.session_id=f.session_id AND r.answered_at IS NULL AND r.cancelled_at IS NULL) AS unanswered
 FROM fix_records f JOIN jobs j ON j.id=f.job_id JOIN assets a ON a.id=f.asset_id JOIN sites s ON s.id=a.site_id
 JOIN tenants t ON t.id=f.tenant_id JOIN users tech ON tech.id=f.confirmed_by LEFT JOIN users reviewer ON reviewer.id=f.reviewed_by
 WHERE (@reviewed::boolean IS NULL OR (f.reviewed_at IS NOT NULL)=@reviewed)
 AND (@outcome::text='' OR f.outcome=@outcome)
 AND (@search::text='' OR strpos(lower(concat_ws(' · ',j.external_ref,s.name,a.manufacturer_text||' '||a.model_text,
  a.serial,tech.name,reviewer.name,f.root_cause)),lower(@search))>0)
), queue AS (
 SELECT *,CASE WHEN reviewed THEN 4 WHEN unanswered OR withheld THEN 0
   WHEN repeat_visit OR outcome='callback' THEN 1 WHEN NOT check_note THEN 2 ELSE 3 END AS priority
 FROM facts
)
SELECT id,job_id,confirmed_at,outcome,source,ref,site,unit,serial,technician,reviewer,cause,action,age,
 reviewed,check_note,repeat_visit,withheld,unanswered,priority FROM queue
WHERE @id::uuid IS NULL OR priority>@priority OR
 (priority=@priority AND (confirmed_at,id)<(@at,@id))
ORDER BY priority,confirmed_at DESC,id DESC LIMIT @page_size`

func (f *Field) ReviewQueue(ctx context.Context, actor auth.Principal, filter domain.ReviewFilter) ([]domain.ReviewItem, error) {
	if !canReviewFix(actor) {
		return nil, domain.ErrForbidden
	}
	var items []domain.ReviewItem
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, reviewQueue, pgx.NamedArgs{
			"reviewed": filter.Reviewed, "outcome": filter.Outcome, "search": strings.TrimSpace(filter.Search),
			"id": pgUUID(filter.After.ID), "priority": filter.After.Priority, "at": filter.After.ConfirmedAt, "page_size": filter.Limit,
		})
		if err != nil {
			return err
		}
		items, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ReviewItem, error) {
			var r domain.ReviewItem
			err := row.Scan(&r.ID, &r.JobID, &r.ConfirmedAt, &r.Outcome, &r.Source, &r.Reference, &r.Site, &r.Unit, &r.Serial,
				&r.Technician, &r.Reviewer, &r.Cause, &r.Action, &r.AgeDays, &r.Reviewed, &r.CheckNote, &r.Repeat, &r.Withheld, &r.Unanswered, &r.Priority)
			return r, err
		})
		return err
	})
	return items, err
}
