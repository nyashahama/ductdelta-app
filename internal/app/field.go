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
	ManualContact(context.Context, auth.Principal) (domain.ManualContact, error)
	SetManualContact(context.Context, auth.Principal, domain.UserID, int, string) error
	OfficeOverview(context.Context, auth.Principal) (domain.OfficeOverview, error)
	OfficeSetup(context.Context, auth.Principal, domain.AssetID, bool) (domain.OfficeSetup, error)
	MatchingFamilies(context.Context, auth.Principal, string, string) ([]domain.EquipmentModel, error)
	ListTechnicians(context.Context, auth.Principal) ([]domain.StaffChoice, error)
	FollowUpRepository
	CreateEquipmentModel(context.Context, auth.Principal, domain.EquipmentModelInput) (domain.EquipmentModel, bool, error)
	ListEquipmentModels(context.Context, auth.Principal, string) ([]domain.EquipmentModel, error)
	CloseFix(context.Context, auth.Principal, domain.FixClose, string) (domain.ConfirmedFix, int, error)
	GetFix(context.Context, auth.Principal, domain.FixRecordID) (domain.ConfirmedFix, error)
	ListFixes(context.Context, auth.Principal, domain.FixFilter) ([]domain.ConfirmedFix, error)
	ReviewQueue(context.Context, auth.Principal, domain.ReviewFilter) ([]domain.ReviewItem, error)
	EditFix(context.Context, auth.Principal, domain.FixEdit, string) (domain.ConfirmedFix, error)
	ReviewFix(context.Context, auth.Principal, domain.FixReview, string) (domain.ConfirmedFix, error)
	ReviewHistory(context.Context, auth.Principal, domain.FixRecordID) ([]domain.ReviewEntry, error)
	CreateSite(context.Context, auth.Principal, domain.SiteInput) (domain.SiteRecord, bool, error)
	GetSite(context.Context, auth.Principal, domain.SiteID) (domain.SiteRecord, error)
	ListSites(context.Context, auth.Principal, domain.SiteFilter) ([]domain.SiteRecord, error)
	UpdateSite(context.Context, auth.Principal, domain.SiteUpdate) (domain.SiteRecord, error)
	CreateAsset(context.Context, auth.Principal, domain.AssetInput) (domain.AssetRecord, bool, error)
	ConfirmAssetForJob(context.Context, auth.Principal, domain.JobAction, domain.AssetInput) (domain.JobRecord, error)
	GetAsset(context.Context, auth.Principal, domain.AssetID) (domain.AssetDetail, error)
	GetNameplate(context.Context, auth.Principal, domain.AssetID) (domain.UploadKey, domain.UserID, error)
	ListAssets(context.Context, auth.Principal, domain.AssetFilter) ([]domain.AssetRecord, error)
	UpdateAsset(context.Context, auth.Principal, domain.AssetUpdate) (domain.AssetRecord, error)
	CreateJob(context.Context, auth.Principal, domain.JobInput, string) (domain.JobRecord, bool, error)
	GetJob(context.Context, auth.Principal, domain.JobID) (domain.JobRecord, error)
	GetJobDetail(context.Context, auth.Principal, domain.JobID) (domain.JobDetail, error)
	ListJobs(context.Context, auth.Principal, domain.JobFilter) ([]domain.JobRecord, error)
	UpdateJob(context.Context, auth.Principal, domain.JobUpdate) (domain.JobRecord, error)
	CancelJob(context.Context, auth.Principal, domain.JobAction, string) (domain.JobRecord, error)
	ReopenJob(context.Context, auth.Principal, domain.JobAction, string, string) (domain.JobRecord, error)
}

type Field struct {
	repo  FieldRepository
	media UploadMediaVerifier
}

func NewField(repo FieldRepository, media ...UploadMediaVerifier) *Field {
	return &Field{repo: repo, media: firstMediaVerifier(media)}
}

func (f *Field) CreateJob(ctx context.Context, principal auth.Principal, input domain.JobInput, requestID string) (domain.JobRecord, bool, error) {
	if err := auth.Require(principal, auth.UseOwnJobs, auth.Resource{TenantID: principal.TenantID, OwnerID: principal.UserID}); err != nil {
		return domain.JobRecord{}, false, err
	}
	if input.ExternalRef != nil {
		if err := requireFieldLead(principal); err != nil {
			return domain.JobRecord{}, false, err
		}
		ref := strings.TrimSpace(*input.ExternalRef)
		if ref == "" || !optionalFieldText(&ref, 100) {
			return domain.JobRecord{}, false, validate(validateField(nil, "external_ref", "Enter a work order reference up to 100 characters.", false))
		}
		input.ExternalRef = &ref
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

// A technician can paste the displayed make and model, each up to 100 characters.
const equipmentSearchLimit = 100 + 1 + 100

func (f *Field) Jobs(ctx context.Context, principal auth.Principal, filter domain.JobFilter) ([]domain.JobRecord, error) {
	if err := auth.Require(principal, auth.UseOwnJobs, auth.Resource{TenantID: principal.TenantID, OwnerID: principal.UserID}); err != nil {
		return nil, err
	}
	if filter.Limit < 1 || filter.Limit > 101 || !optionalFieldText(&filter.Query, equipmentSearchLimit) {
		return nil, domain.ErrBadRequest
	}
	if filter.Status != "" && !validJobStatus(filter.Status) {
		return nil, domain.ErrBadRequest
	}
	switch filter.View {
	case domain.JobQueue, domain.JobDay:
	case domain.JobHistory:
		if filter.Active || filter.Status == domain.JobOpen || filter.Status == domain.JobInProgress {
			return nil, domain.ErrBadRequest
		}
	default:
		return nil, domain.ErrBadRequest
	}
	filter.Query = strings.TrimSpace(filter.Query)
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

func (f *Field) UpdateJob(ctx context.Context, actor auth.Principal, input domain.JobUpdate) (domain.JobRecord, error) {
	if input.AssignedTo != nil && *input.AssignedTo != actor.UserID {
		if err := requireFieldLead(actor); err != nil {
			return domain.JobRecord{}, err
		}
	}
	fields := validateField(nil, "body", "Provide at least one field to edit.", input.AssetID != nil || input.ReportedFault != nil || input.AssignedTo != nil)
	fields = validateField(fields, "reported_fault", "Use at most 2,000 characters.", optionalFieldText(input.ReportedFault, 2000))
	if err := validate(fields); err != nil {
		return domain.JobRecord{}, err
	}
	return f.repo.UpdateJob(ctx, actor, input)
}

func (f *Field) CancelJob(ctx context.Context, actor auth.Principal, input domain.JobAction, requestID string) (domain.JobRecord, error) {
	return f.repo.CancelJob(ctx, actor, input, requestID)
}

func (f *Field) ReopenJob(ctx context.Context, actor auth.Principal, input domain.JobAction, reason, requestID string) (domain.JobRecord, error) {
	if err := requireFieldLead(actor); err != nil {
		return domain.JobRecord{}, err
	}
	reason = strings.TrimSpace(reason)
	if !optionalFieldText(&reason, 1000) || utf8.RuneCountInString(reason) < 3 {
		return domain.JobRecord{}, validate(validateField(nil, "reason", "Enter a reason between 3 and 1,000 characters.", false))
	}
	return f.repo.ReopenJob(ctx, actor, input, reason, requestID)
}

func (f *Field) JobDetail(ctx context.Context, actor auth.Principal, id domain.JobID) (domain.JobDetail, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.JobDetail{}, err
	}
	return f.repo.GetJobDetail(ctx, actor, id)
}
