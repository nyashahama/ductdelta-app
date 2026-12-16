package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// Lock in the same order as an ask or a close. Resolve the recipient and
// the final state again after the lock, even if a form was open for hours.
func (s *Sessions) RespondToHelp(ctx context.Context, p auth.Principal, id domain.LeadRequestID, visit domain.SessionID, response domain.LeadResponse, requestID string) (domain.LeadRequest, error) {
	var result domain.LeadRequest
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		cancel := response.Action == domain.CancelHelp
		if !cancel {
			if err := auth.Require(p, auth.ViewTenantJobs, auth.Resource{TenantID: p.TenantID}); err != nil {
				return err
			}
			existing, err := readLeadRequest(ctx, tx, id)
			if err != nil {
				return err
			}
			if existing.RecipientID != p.UserID {
				return domain.ErrNotFound
			}
			visit = existing.SessionID
		}
		row, err := getSessionRow(ctx, tx, visit, true)
		if err != nil {
			return err
		}
		if cancel {
			if err := sessionAccess(p, row.owner, true); err != nil {
				return err
			}
		}
		result, err = readLeadRequest(ctx, tx, id)
		if err != nil {
			return err
		}
		if result.SessionID != visit || cancel && result.RequestedBy != p.UserID ||
			!cancel && (!result.RecipientActive || result.RecipientID != p.UserID) {
			return domain.ErrNotFound
		}
		change, err := result.ApplyResponse(response)
		if err != nil || !change {
			return err
		}
		switch response.Action {
		case domain.AcknowledgeHelp:
			_, err = tx.Exec(ctx, `UPDATE lead_requests SET acknowledged_at=clock_timestamp() WHERE id=$1`, pgUUID(id))
		case domain.ReplyToHelp:
			_, err = tx.Exec(ctx, `UPDATE lead_requests SET acknowledged_at=coalesce(acknowledged_at,statement_timestamp()),
                answered_at=statement_timestamp(),reply=$2 WHERE id=$1`, pgUUID(id), response.Reply)
		case domain.CancelHelp:
			_, err = tx.Exec(ctx, `UPDATE lead_requests SET cancelled_at=clock_timestamp() WHERE id=$1`, pgUUID(id))
		}
		if err != nil {
			return err
		}
		result, err = readLeadRequest(ctx, tx, id)
		if err != nil {
			return err
		}
		return recordIdentityAudit(ctx, tx, p.TenantID, p.UserID, "help."+string(response.Action), "lead_request", pgUUID(id), requestID, map[string]any{"session_id": visit})
	})
	return result, err
}
