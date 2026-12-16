package app

import (
	"context"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (d *Diagnosis) VisitHelp(ctx context.Context, p auth.Principal, id domain.SessionID) (domain.VisitHelp, error) {
	if err := fieldAccess(p); err != nil {
		return domain.VisitHelp{}, err
	}
	return d.repo.VisitHelp(ctx, p, id)
}

func (d *Diagnosis) AskLead(ctx context.Context, p auth.Principal, id domain.SessionID, q domain.LeadQuestion, requestID string) (domain.LeadRequest, bool, error) {
	if err := fieldAccess(p); err != nil {
		return domain.LeadRequest{}, false, err
	}
	if id.IsZero() || q.ID.IsZero() {
		return domain.LeadRequest{}, false, domain.ErrBadRequest
	}
	q.Question = strings.TrimSpace(q.Question)
	fields := validateField(nil, "question", "Ask your question in 1 to 1,000 characters.", eventText(q.Question, 1, 1000))
	fields = validateField(fields, "recipient_id", "Choose another active lead or administrator.", !q.RecipientID.IsZero() && q.RecipientID != p.UserID)
	if err := validate(fields); err != nil {
		return domain.LeadRequest{}, false, err
	}
	return d.repo.AskLead(ctx, p, id, q, requestID)
}

func (d *Diagnosis) CancelHelp(ctx context.Context, p auth.Principal, visit domain.SessionID, id domain.LeadRequestID, requestID string) (domain.LeadRequest, error) {
	if err := fieldAccess(p); err != nil {
		return domain.LeadRequest{}, err
	}
	return d.repo.RespondToHelp(ctx, p, id, visit, domain.LeadResponse{Action: domain.CancelHelp}, requestID)
}

func (d *Diagnosis) LeadInbox(ctx context.Context, p auth.Principal, offset int) ([]domain.LeadRequest, error) {
	if err := requireFieldLead(p); err != nil {
		return nil, err
	}
	if offset < 0 {
		return nil, domain.ErrBadRequest
	}
	return d.repo.LeadInbox(ctx, p, offset)
}

func (d *Diagnosis) AssignedHelp(ctx context.Context, p auth.Principal, id domain.LeadRequestID) (domain.LeadRequest, error) {
	if err := requireFieldLead(p); err != nil {
		return domain.LeadRequest{}, err
	}
	return d.repo.AssignedHelp(ctx, p, id)
}

func (d *Diagnosis) RespondToHelp(ctx context.Context, p auth.Principal, id domain.LeadRequestID, response domain.LeadResponse, requestID string) (domain.LeadRequest, error) {
	if err := requireFieldLead(p); err != nil {
		return domain.LeadRequest{}, err
	}
	response.Reply = strings.TrimSpace(response.Reply)
	switch response.Action {
	case domain.AcknowledgeHelp:
		if response.Reply != "" {
			return domain.LeadRequest{}, domain.ErrBadRequest
		}
	case domain.ReplyToHelp:
		if !eventText(response.Reply, 1, 2000) {
			return domain.LeadRequest{}, validate(validateField(nil, "reply", "Enter a reply in 1 to 2,000 characters.", false))
		}
	default:
		return domain.LeadRequest{}, domain.ErrBadRequest
	}
	return d.repo.RespondToHelp(ctx, p, id, domain.SessionID{}, response, requestID)
}
