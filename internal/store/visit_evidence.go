package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type VisitEvidence struct {
	Now, Start, End, Until time.Time
	Jobs                   []VisitOrder
	Sessions               []VisitSession
	Fixes                  []VisitFix
	Reopened               []VisitReopen
}

type VisitOrder struct {
	ID                 domain.JobID
	Reference, Unit    string
	Opened, Created    time.Time
	Imported, FollowUp bool
}

type VisitSession struct {
	Job                 domain.JobID
	ID                  domain.SessionID
	Started             time.Time
	Abandoned, Card     bool
	Accepted            *time.Time
	Calls               int
	Micros              int64
	Unsettled, Requests int
}

type VisitFix struct {
	Job                              domain.JobID
	ID                               domain.FixRecordID
	Confirmed                        time.Time
	Outcome                          domain.Outcome
	Source                           domain.OutcomeSource
	Reviews, Minutes, MissingMinutes int
}

type VisitReopen struct {
	Job     domain.JobID
	Fix     domain.FixRecordID
	Version int
	At      time.Time
	Kind    domain.ReopenKind
}

// VisitEvidence reads a consistent, tenant-scoped ledger without private notes,
// transcripts or photos. Keep each one-to-many relation separate: joining two
// reviews to three calls must not turn three charges into six.
func (s *TenantData) VisitEvidence(ctx context.Context, actor auth.Principal, period domain.VisitRange, refs []string) (VisitEvidence, error) {
	var e VisitEvidence
	if err := auth.Require(actor, auth.ManageTenantData, auth.Resource{TenantID: actor.TenantID}); err != nil {
		return e, err
	}
	err := withTenantSnapshot(ctx, s.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		var zone string
		if err := tx.QueryRow(ctx, "SELECT time_zone,now() FROM tenants WHERE id=current_tenant()").Scan(&zone, &e.Now); err != nil {
			return err
		}
		loc, err := time.LoadLocation(zone)
		if err != nil {
			return err
		}
		e.Now = e.Now.In(loc)
		e.Start, e.End, e.Until, err = period.Limits(e.Now)
		if err != nil {
			return err
		}

		e.Jobs, err = visitFacts[VisitOrder](ctx, tx, `SELECT j.id,coalesce(j.external_ref,''),coalesce(a.external_ref,''),
            j.opened_at,j.created_at,j.source='import',
            EXISTS(SELECT FROM job_follow_ups p WHERE p.job_id=j.id AND p.retired_at IS NULL)
            FROM jobs j LEFT JOIN assets a ON a.id=j.asset_id
            WHERE j.status<>'cancelled' AND j.opened_at<$2 AND
            (j.opened_at>=$1 OR j.external_ref=ANY($3::text[]) OR
                EXISTS(SELECT FROM job_reopenings r WHERE r.job_id=j.id AND r.occurred_at>=$1 AND r.occurred_at<$2))
            ORDER BY j.opened_at,j.id`, e.Start, e.Until, refs)
		if err != nil {
			return err
		}
		e.Sessions, err = visitFacts[VisitSession](ctx, tx, `SELECT s.job_id,s.id,s.created_at,s.status='abandoned',
            EXISTS(SELECT FROM session_events e WHERE e.session_id=s.id AND e.kind='step_card' AND e.created_at<$2),
            (SELECT min(e.created_at) FROM session_events e WHERE e.session_id=s.id AND e.kind='conclusion_accepted' AND e.created_at<$2),
            coalesce(c.calls,0),coalesce(c.micros,0),coalesce(m.unsettled,0),
            (SELECT count(*) FROM lead_requests r WHERE r.session_id=s.id AND r.requested_at<$2)
            FROM sessions s LEFT JOIN (
                SELECT session_id,count(*) calls,(sum(cost_usd)*1000000)::bigint micros
                FROM llm_calls WHERE created_at>=$1 AND created_at<$2 GROUP BY session_id
            ) c ON c.session_id=s.id
            LEFT JOIN (
                SELECT session_id,count(*) unsettled FROM model_call_reservations
                WHERE started_at>=$1 AND started_at<$2 GROUP BY session_id
            ) m ON m.session_id=s.id
            WHERE s.created_at>=$1 AND s.created_at<$2 ORDER BY s.created_at,s.id`, e.Start, e.Until)
		if err != nil {
			return err
		}
		e.Fixes, err = visitFacts[VisitFix](ctx, tx, `SELECT f.job_id,f.id,f.confirmed_at,f.outcome,coalesce(f.outcome_source,''),
            count(r.fix_record_id),coalesce(sum(r.minutes),0),count(r.fix_record_id)-count(r.minutes)
            FROM fix_records f LEFT JOIN fix_reviews r ON r.fix_record_id=f.id
            WHERE f.confirmed_at>=$1 AND f.confirmed_at<$2 GROUP BY f.id ORDER BY f.confirmed_at,f.id`, e.Start, e.Until)
		if err != nil {
			return err
		}
		e.Reopened, err = visitFacts[VisitReopen](ctx, tx, `SELECT job_id,coalesce(fix_record_id,'00000000-0000-0000-0000-000000000000'),
            closed_version,occurred_at,kind FROM job_reopenings
            WHERE occurred_at>=$1 AND occurred_at<$2 ORDER BY occurred_at,job_id,closed_version`, e.Start, e.Until)
		return err
	})
	return e, err
}

func visitFacts[T any](ctx context.Context, tx pgx.Tx, query string, args ...any) ([]T, error) {
	const limit = 20000
	rows, err := tx.Query(ctx, query+" LIMIT 20001", args...)
	if err != nil {
		return nil, err
	}
	records, err := pgx.CollectRows(rows, pgx.RowToStructByPos[T])
	if err == nil && len(records) > limit {
		return nil, &domain.ValidationError{Fields: []domain.FieldError{{Field: "visits", Message: "Choose a shorter period with at most 20,000 records of each kind."}}}
	}
	return records, err
}

func (s *TenantData) AuditVisitComparison(ctx context.Context, p auth.Principal, period domain.VisitRange, digest string, eligible int, requestID string) error {
	if err := auth.Require(p, auth.ManageTenantData, auth.Resource{TenantID: p.TenantID}); err != nil {
		return err
	}
	return WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		return recordIdentityAudit(ctx, tx, p.TenantID, p.UserID, "visits_compared", "tenant", pgUUID(p.TenantID), requestID, map[string]any{
			"from": period.From, "through": period.Through, "history_through": period.HistoryThrough,
			"complete": period.Complete, "source_sha256": digest, "eligible": eligible, "expected": period.Expected,
		})
	})
}
