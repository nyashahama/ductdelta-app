package app

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// FieldRepository persists field work in a tenant-scoped transaction.
type FieldRepository interface {
	CreateJob(context.Context, auth.Principal, domain.JobInput, string) (domain.JobRecord, bool, error)
	GetJob(context.Context, auth.Principal, domain.JobID) (domain.JobRecord, error)
	ListJobs(context.Context, auth.Principal, domain.JobFilter) ([]domain.JobRecord, error)
}

type Field struct {
	repo FieldRepository
}

func NewField(repo FieldRepository) *Field {
	return &Field{repo: repo}
}

func (f *Field) CreateJob(ctx context.Context, principal auth.Principal, input domain.JobInput, requestID string) (domain.JobRecord, bool, error) {
	if err := auth.Require(principal, auth.UseOwnJobs, auth.Resource{TenantID: principal.TenantID, OwnerID: principal.UserID}); err != nil {
		return domain.JobRecord{}, false, err
	}
	if input.AssignedTo == nil {
		input.AssignedTo = &principal.UserID
	} else if *input.AssignedTo != principal.UserID {
		if err := requireFieldLead(principal); err != nil {
			return domain.JobRecord{}, false, err
		}
	}
	fields := validateField(nil, "id", "Must be a UUIDv7.", uuid.UUID(input.ID).Version() == 7)
	fields = validateField(fields, "asset_id", "Must be a nonzero asset ID.", input.AssetID == nil || !input.AssetID.IsZero())
	fields = validateField(fields, "reported_fault", "Use at most 2,000 characters.", optionalFieldText(input.ReportedFault, 2000))
	if err := validate(fields); err != nil {
		return domain.JobRecord{}, false, err
	}
	return f.repo.CreateJob(ctx, principal, input, requestID)
}

func (f *Field) Job(ctx context.Context, principal auth.Principal, id domain.JobID) (domain.JobRecord, error) {
	if err := auth.Require(principal, auth.UseOwnJobs, auth.Resource{TenantID: principal.TenantID, OwnerID: principal.UserID}); err != nil {
		return domain.JobRecord{}, err
	}
	return f.repo.GetJob(ctx, principal, id)
}

func (f *Field) Jobs(ctx context.Context, principal auth.Principal, filter domain.JobFilter) ([]domain.JobRecord, error) {
	if err := auth.Require(principal, auth.UseOwnJobs, auth.Resource{TenantID: principal.TenantID, OwnerID: principal.UserID}); err != nil {
		return nil, err
	}
	if filter.Limit < 1 || filter.Limit > 101 {
		return nil, domain.ErrBadRequest
	}
	if filter.Status != "" && !validJobStatus(filter.Status) {
		return nil, domain.ErrBadRequest
	}
	filter.Mine = filter.Mine || requireFieldLead(principal) != nil
	return f.repo.ListJobs(ctx, principal, filter)
}

func optionalFieldText(value *string, maxRunes int) bool {
	return value == nil || (utf8.ValidString(*value) && utf8.RuneCountInString(*value) <= maxRunes && !strings.ContainsRune(*value, 0))
}

func validJobStatus(status domain.JobStatus) bool {
	switch status {
	case domain.JobOpen, domain.JobInProgress, domain.JobClosed, domain.JobCancelled:
		return true
	}
	return false
}

func requireFieldLead(principal auth.Principal) error {
	return auth.Require(principal, auth.ViewTenantJobs, auth.Resource{TenantID: principal.TenantID})
}
