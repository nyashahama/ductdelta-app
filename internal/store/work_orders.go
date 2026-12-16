package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
)

// WorkOrderRow is one job, including calls where no diagnosis was started.
// Only a closed job's latest confirmed report describes its current repair.
type WorkOrderRow struct {
	Reference, Asset, SiteRef, Site, Make, Model, Serial           string
	JobID, Source, Status, AssignedEmail                           string
	Opened                                                         time.Time
	Closed                                                         *time.Time
	Fault, HistoricalNotes                                         string
	Reports                                                        int
	FixID, Cause, Action, Parts, Notes, Outcome                    string
	Confirmed                                                      *time.Time
	ConfirmedBy                                                    string
	VisitResult, VisitSummary, NextAction, FollowUpOwner, UpdateBy string
	ServiceResult, TimeZone                                        string
}

func (s *TenantData) WorkOrders(ctx context.Context, p auth.Principal, from, through, requestID string, visit func(WorkOrderRow) error) error {
	return WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT coalesce(j.external_ref,''),coalesce(a.external_ref,''),coalesce(s.external_ref,''),
			coalesce(s.name,''),coalesce(a.manufacturer_text,''),coalesce(a.model_text,''),coalesce(a.serial,''),
			j.id::text,j.source,j.status,coalesce(u.email::text,''),j.opened_at,j.closed_at,
			coalesce(j.reported_fault,''),coalesce(j.resolution_notes,''),
			(SELECT count(*) FROM fix_records WHERE job_id=j.id),
			coalesce(f.id::text,''),coalesce(f.root_cause,''),coalesce(f.action,''),
			coalesce((SELECT jsonb_agg(jsonb_build_object('part_number',part_number,'quantity',quantity,
				'description',description) ORDER BY part_number,id)::text FROM parts_used WHERE fix_record_id=f.id),'[]'),
			coalesce(f.notes,''),coalesce(f.outcome,''),f.confirmed_at,coalesce(tech.name,''),
			coalesce(p.result,''),coalesce(p.summary,''),coalesce(p.next_action,''),coalesce(o.name,''),coalesce(p.update_by::text,''),
			coalesce(f.service_result,''),t.time_zone
			FROM jobs j JOIN tenants t ON t.id=j.tenant_id
			LEFT JOIN users u ON u.id=j.assigned_to
			LEFT JOIN assets a ON a.id=j.asset_id LEFT JOIN sites s ON s.id=a.site_id
			LEFT JOIN LATERAL (SELECT * FROM fix_records WHERE job_id=j.id AND j.status='closed'
				ORDER BY confirmed_at DESC,id DESC LIMIT 1) f ON true
			LEFT JOIN users tech ON tech.id=f.confirmed_by
			LEFT JOIN job_follow_ups p ON p.job_id=j.id AND p.retired_at IS NULL
			LEFT JOIN users o ON o.id=p.owner_id
			WHERE ($1::text='' OR j.opened_at >= (nullif($1,'')::date::timestamp AT TIME ZONE t.time_zone))
			AND ($2::text='' OR j.opened_at < ((nullif($2,'')::date+1)::timestamp AT TIME ZONE t.time_zone))
			ORDER BY j.opened_at,j.id`, from, through)
		if err != nil {
			return err
		}
		defer rows.Close()
		count := 0
		for rows.Next() {
			row, err := pgx.RowToStructByPos[WorkOrderRow](rows)
			if err != nil {
				return err
			}
			if err := visit(row); err != nil {
				return err
			}
			count++
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return recordIdentityAudit(ctx, tx, p.TenantID, p.UserID, "work_orders_exported", "tenant", pgUUID(p.TenantID), requestID,
			map[string]any{"from": from, "through": through, "rows": count})
	})
}
