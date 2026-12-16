package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// Join the unit selected at the start of this visit. A later job reassignment
// must never put the replacement unit's serial number on an earlier question.
const leadQuery = `SELECT r.id,r.recipient_id,r.question,r.session_id,s.job_id,
 coalesce(j.external_ref,''),coalesce(site.name,''),concat_ws(' ',a.manufacturer_text,a.model_text),coalesce(a.serial,''),
 r.requested_by,tech.name,lead_user.name,lead_user.active AND lead_user.role IN ('lead','admin'),
 CASE WHEN r.cancelled_at IS NOT NULL THEN 'cancelled' WHEN r.answered_at IS NOT NULL THEN 'answered'
      WHEN s.status NOT IN ('active','concluded') THEN 'ended'
      WHEN r.acknowledged_at IS NOT NULL THEN 'acknowledged' ELSE 'sent' END,
 r.requested_at,r.acknowledged_at,r.answered_at,r.cancelled_at,coalesce(r.reply,'')
 FROM lead_requests r JOIN sessions s ON s.id=r.session_id JOIN jobs j ON j.id=s.job_id
 JOIN users tech ON tech.id=r.requested_by JOIN users lead_user ON lead_user.id=r.recipient_id
 LEFT JOIN session_prompt_contexts c ON c.session_id=s.id
 LEFT JOIN assets a ON a.id=c.asset_id LEFT JOIN sites site ON site.id=a.site_id`

func scanLeadRequest(row pgx.Row) (domain.LeadRequest, error) {
	var r domain.LeadRequest
	err := row.Scan(&r.ID, &r.RecipientID, &r.Question, &r.SessionID, &r.JobID, &r.Reference, &r.Site, &r.Equipment, &r.Serial,
		&r.RequestedBy, &r.RequesterName, &r.RecipientName, &r.RecipientActive, &r.Status, &r.RequestedAt,
		&r.AcknowledgedAt, &r.AnsweredAt, &r.CancelledAt, &r.Reply)
	if errors.Is(err, pgx.ErrNoRows) {
		err = domain.ErrNotFound
	}
	return r, err
}

func readLeadRequest(ctx context.Context, tx pgx.Tx, id domain.LeadRequestID) (domain.LeadRequest, error) {
	return scanLeadRequest(tx.QueryRow(ctx, leadQuery+" WHERE r.id=$1", pgUUID(id)))
}

func collectHelp(rows pgx.Rows, err error) ([]domain.LeadRequest, error) {
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.LeadRequest, error) { return scanLeadRequest(row) })
}

func (s *Sessions) VisitHelp(ctx context.Context, p auth.Principal, id domain.SessionID) (domain.VisitHelp, error) {
	state := domain.VisitHelp{Recipients: []domain.LeadRecipient{}}
	err := s.withSessionSnapshot(ctx, p.TenantID, func(tx pgx.Tx) error {
		row, err := selectSessionRow(ctx, tx, id, "")
		if err != nil {
			return err
		}
		if err := sessionAccess(p, row.owner, true); err != nil {
			return err
		}
		state.Active = row.Status.CanRequestHelp()
		state.Requests, err = collectHelp(tx.Query(ctx, leadQuery+" WHERE s.id=$1 AND r.requested_by=$2 ORDER BY r.requested_at DESC,r.id DESC", pgUUID(id), pgUUID(p.UserID)))
		if err != nil || !state.Active {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id,name,role FROM users WHERE active AND role IN ('lead','admin') AND id<>$1 ORDER BY name,id`, pgUUID(p.UserID))
		if err != nil {
			return err
		}
		state.Recipients, err = pgx.CollectRows(rows, pgx.RowToStructByPos[domain.LeadRecipient])
		return err
	})
	return state, err
}

func (s *Sessions) AskLead(ctx context.Context, p auth.Principal, id domain.SessionID, q domain.LeadQuestion, requestID string) (domain.LeadRequest, bool, error) {
	var result domain.LeadRequest
	var created bool
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := sessionAccess(p, row.owner, true); err != nil {
			return err
		}
		previous, err := readLeadRequest(ctx, tx, q.ID)
		if err == nil {
			if previous.SessionID != id || previous.RequestedBy != p.UserID || previous.LeadQuestion != q {
				return domain.ErrIdempotencyMismatch
			}
			result = previous
			return nil
		}
		if !errors.Is(err, domain.ErrNotFound) {
			return err
		}
		if !row.Status.CanRequestHelp() {
			return domain.ErrInvalidTransition
		}
		var active bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM users WHERE id=$1 AND id<>$2 AND active AND role IN ('lead','admin') FOR SHARE)`, pgUUID(q.RecipientID), pgUUID(p.UserID)).Scan(&active); err != nil {
			return err
		}
		if !active {
			return domain.ErrValidation
		}
		tag, err := tx.Exec(ctx, `INSERT INTO lead_requests (tenant_id,id,session_id,requested_by,recipient_id,question)
            VALUES (current_tenant(),$1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
			pgUUID(q.ID), pgUUID(id), pgUUID(p.UserID), pgUUID(q.RecipientID), q.Question)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return domain.ErrConflict
		}
		result, err = readLeadRequest(ctx, tx, q.ID)
		if err != nil {
			return err
		}
		created = true
		return recordIdentityAudit(ctx, tx, p.TenantID, p.UserID, "help.request", "lead_request", pgUUID(q.ID), requestID, map[string]any{"session_id": id, "recipient_id": q.RecipientID})
	})
	return result, created, err
}

func (s *Sessions) LeadInbox(ctx context.Context, p auth.Principal, offset int) ([]domain.LeadRequest, error) {
	var list []domain.LeadRequest
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		if err := auth.Require(p, auth.ViewTenantJobs, auth.Resource{TenantID: p.TenantID}); err != nil {
			return err
		}
		var err error
		list, err = collectHelp(tx.Query(ctx, leadQuery+` WHERE r.recipient_id=$1 AND r.answered_at IS NULL AND r.cancelled_at IS NULL
            AND s.status IN ('active','concluded') AND lead_user.active AND lead_user.role IN ('lead','admin')
            ORDER BY r.requested_at,r.id LIMIT 51 OFFSET $2`, pgUUID(p.UserID), offset))
		return err
	})
	return list, err
}

func (s *Sessions) AssignedHelp(ctx context.Context, p auth.Principal, id domain.LeadRequestID) (domain.LeadRequest, error) {
	var r domain.LeadRequest
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		if err := auth.Require(p, auth.ViewTenantJobs, auth.Resource{TenantID: p.TenantID}); err != nil {
			return err
		}
		var err error
		r, err = scanLeadRequest(tx.QueryRow(ctx, leadQuery+` WHERE r.id=$1 AND r.recipient_id=$2 AND lead_user.active AND lead_user.role IN ('lead','admin')`, pgUUID(id), pgUUID(p.UserID)))
		return err
	})
	return r, err
}
