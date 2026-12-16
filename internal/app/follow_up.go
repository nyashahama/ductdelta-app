package app

import (
	"context"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type FollowUpRepository interface {
	FollowUp(context.Context, auth.Principal, domain.JobID) (domain.FollowUpState, error)
	PendingFollowUps(context.Context, auth.Principal, int) ([]domain.FollowUp, error)
	SaveFollowUp(context.Context, auth.Principal, domain.JobAction, domain.FollowUpInput, string) (domain.JobRecord, error)
}

func (f *Field) FollowUp(ctx context.Context, actor auth.Principal, id domain.JobID) (domain.FollowUpState, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.FollowUpState{}, err
	}
	return f.repo.FollowUp(ctx, actor, id)
}

func (f *Field) PendingFollowUps(ctx context.Context, actor auth.Principal, offset int) ([]domain.FollowUp, error) {
	if err := requireFieldLead(actor); err != nil {
		return nil, err
	}
	if offset < 0 {
		return nil, domain.ErrBadRequest
	}
	return f.repo.PendingFollowUps(ctx, actor, offset)
}

func (f *Field) SaveFollowUp(ctx context.Context, actor auth.Principal, action domain.JobAction, input domain.FollowUpInput, requestID string) (domain.JobRecord, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.JobRecord{}, err
	}
	if action.Key.IsZero() || action.Version < 1 {
		return domain.JobRecord{}, domain.ErrBadRequest
	}
	switch input.Result {
	case "temporary", "awaiting_part", "awaiting_approval", "needs_lead", "unable_to_verify":
	default:
		return domain.JobRecord{}, domain.ErrBadRequest
	}
	input.Summary = strings.TrimSpace(input.Summary)
	input.NextAction = strings.TrimSpace(input.NextAction)
	fields := validateField(nil, "summary", "Describe the work and current service in 1 to 1,000 characters.", input.Summary != "" && optionalFieldText(&input.Summary, 1000))
	fields = validateField(fields, "next_action", "Describe the next action in 1 to 500 characters.", input.NextAction != "" && optionalFieldText(&input.NextAction, 500))
	fields = validateField(fields, "owner_id", "Choose an active owner.", !input.OwnerID.IsZero())
	date, err := time.Parse(time.DateOnly, input.UpdateBy)
	fields = validateField(fields, "update_by", "Enter the next customer update date.", err == nil && date.Year() > 0)
	if err := validate(fields); err != nil {
		return domain.JobRecord{}, err
	}
	return f.repo.SaveFollowUp(ctx, actor, action, input, requestID)
}
