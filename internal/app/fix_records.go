package app

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (f *Field) CloseFix(ctx context.Context, actor auth.Principal, input domain.FixClose, requestID string) (domain.ConfirmedFix, int, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.ConfirmedFix{}, 0, err
	}
	fix := &input.Fix
	if err := fix.ServiceResult.Validate(fix.Notes); err != nil {
		return domain.ConfirmedFix{}, 0, err
	}
	fix.RootCause = strings.TrimSpace(fix.RootCause)
	fix.Action = strings.TrimSpace(fix.Action)
	fix.Symptom = strings.TrimSpace(fix.Symptom)
	fields := validateField(nil, "id", "Must be a UUIDv7.", uuid.UUID(fix.ID).Version() == 7)
	fields = validateField(fields, "symptom", "Use at most 4,000 characters.", optionalFieldText(&fix.Symptom, 4000))
	fields = validateField(fields, "root_cause", "Enter a root cause up to 2,000 characters.", fix.RootCause != "" && optionalFieldText(&fix.RootCause, 2000))
	fields = validateField(fields, "action", "Enter an action up to 4,000 characters.", fix.Action != "" && optionalFieldText(&fix.Action, 4000))
	fields = validateField(fields, "notes", "Use at most 4,000 characters.", optionalFieldText(fix.Notes, 4000))
	fields = validateField(fields, "accepted_brain_conclusion", "This choice requires a diagnostic session.", !input.SessionID.IsZero() || !fix.AcceptedBrainConclusion)
	fields = validateFixHistory(fields, fix.FaultCodes, fix.PartsUsed, fix.Refrigerant)
	if err := validate(fields); err != nil {
		return domain.ConfirmedFix{}, 0, err
	}
	return f.repo.CloseFix(ctx, actor, input, requestID)
}

func (f *Field) Fix(ctx context.Context, actor auth.Principal, id domain.FixRecordID) (domain.ConfirmedFix, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.ConfirmedFix{}, err
	}
	return f.repo.GetFix(ctx, actor, id)
}

func (f *Field) Fixes(ctx context.Context, actor auth.Principal, filter domain.FixFilter) ([]domain.ConfirmedFix, error) {
	if err := requireFieldLead(actor); err != nil {
		return nil, err
	}
	if filter.Limit < 1 || filter.Limit > 101 || (filter.Outcome != "" && !validOutcome(filter.Outcome, true)) {
		return nil, domain.ErrBadRequest
	}
	return f.repo.ListFixes(ctx, actor, filter)
}

func (f *Field) EditFix(ctx context.Context, actor auth.Principal, input domain.FixEdit, requestID string) (domain.ConfirmedFix, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.ConfirmedFix{}, err
	}
	p := &input.Patch
	fields := validateField(nil, "body", "Provide a field to edit.",
		p.RootCause != nil || p.Action != nil || p.Notes.Present || p.FaultCodes != nil || p.PartsUsed != nil || p.Refrigerant != nil || p.ServiceResult != nil)
	if p.RootCause != nil {
		p.RootCause = trimmedNonNil(p.RootCause)
		fields = validateField(fields, "root_cause", "Enter a root cause up to 2,000 characters.", *p.RootCause != "" && optionalFieldText(p.RootCause, 2000))
	}
	if p.Action != nil {
		p.Action = trimmedNonNil(p.Action)
		fields = validateField(fields, "action", "Enter an action up to 4,000 characters.", *p.Action != "" && optionalFieldText(p.Action, 4000))
	}
	fields = validateField(fields, "notes", "Use at most 4,000 characters.", optionalFieldText(p.Notes.Value, 4000))
	fields = validateFixHistory(fields, fixValues(p.FaultCodes), fixValues(p.PartsUsed), fixValues(p.Refrigerant))
	if err := validate(fields); err != nil {
		return domain.ConfirmedFix{}, err
	}
	return f.repo.EditFix(ctx, actor, input, requestID)
}

func (f *Field) ReviewFix(ctx context.Context, actor auth.Principal, input domain.FixReview, requestID string) (domain.ConfirmedFix, error) {
	if err := auth.Require(actor, auth.ReviewFixesAndReopenJobs, auth.Resource{TenantID: actor.TenantID}); err != nil {
		return domain.ConfirmedFix{}, err
	}
	fields := validateField(nil, "outcome_override", "Must be held, callback, or unknown.", input.OutcomeOverride == "" || validOutcome(input.OutcomeOverride, false))
	fields = validateField(fields, "note", "Use at most 2,000 characters.", optionalFieldText(&input.Note, 2000))
	fields = validateField(fields, "note", "Explain the evidence for this decision.", input.OutcomeOverride == "" || strings.TrimSpace(input.Note) != "")
	fields = validateField(fields, "minutes", "Enter 0 to 1,440 whole minutes.", input.Minutes == nil || *input.Minutes >= 0 && *input.Minutes <= 1440)
	fields = validateField(fields, "team_note", "Use at most 1,000 characters.", optionalFieldText(input.TeamNote, 1000))
	if err := validate(fields); err != nil {
		return domain.ConfirmedFix{}, err
	}
	return f.repo.ReviewFix(ctx, actor, input, requestID)
}

func (f *Field) ReviewHistory(ctx context.Context, actor auth.Principal, id domain.FixRecordID) ([]domain.ReviewEntry, error) {
	if err := requireFieldLead(actor); err != nil {
		return nil, err
	}
	return f.repo.ReviewHistory(ctx, actor, id)
}

func fixValues[T any](values *[]T) []T {
	if values == nil {
		return nil
	}
	return *values
}

func trimmedNonNil(value *string) *string {
	s := strings.TrimSpace(*value)
	return &s
}

func validOutcome(value domain.Outcome, pending bool) bool {
	return value == domain.OutcomeHeld || value == domain.OutcomeCallback || value == domain.OutcomeUnknown ||
		(pending && value == domain.OutcomePending)
}

var fixRefrigerantPattern = regexp.MustCompile(`^R-?[0-9A-Z]+$`)

func validateFixHistory(fields []domain.FieldError, faultCodes []string, parts []domain.FixPart, refrigerant []domain.FixRefrigerant) []domain.FieldError {
	fields = validateField(fields, "fault_codes", "Enter up to 20 fault codes.", len(faultCodes) <= 20)
	for i, code := range faultCodes {
		fields = validateField(fields, fmt.Sprintf("fault_codes[%d]", i), "Use at most 40 characters.", optionalFieldText(&code, 40))
	}
	fields = validateField(fields, "parts_used", "Enter up to 30 parts.", len(parts) <= 30)
	for i, part := range parts {
		field := fmt.Sprintf("parts_used[%d]", i)
		fields = validateField(fields, field+".part_number", "Enter a part number up to 60 characters.",
			strings.TrimSpace(part.PartNumber) != "" && optionalFieldText(&part.PartNumber, 60))
		fields = validateField(fields, field+".description", "Use at most 200 characters.", optionalFieldText(part.Description, 200))
		fields = validateField(fields, field+".quantity", "Use a positive quantity with up to two decimal places.",
			part.Quantity > 0 && fixQuantity(part.Quantity, 99_999_999.99))
	}
	fields = validateField(fields, "refrigerant", "Enter up to five refrigerant entries.", len(refrigerant) <= 5)
	for i, entry := range refrigerant {
		field := fmt.Sprintf("refrigerant[%d]", i)
		fields = validateField(fields, field+".refrigerant", "Enter a refrigerant designation such as R410A.",
			len(entry.Refrigerant) <= 20 && fixRefrigerantPattern.MatchString(entry.Refrigerant))
		fields = validateField(fields, field, "Enter a recovered or charged amount in pounds using up to two decimal places.",
			fixQuantity(entry.RecoveredLB, 999_999.99) && fixQuantity(entry.ChargedLB, 999_999.99) &&
				(entry.RecoveredLB > 0 || entry.ChargedLB > 0))
	}
	return fields
}

func fixQuantity(value, max float64) bool {
	return value >= 0 && value <= max && math.Abs(value*100-math.Round(value*100)) < 0.00001
}

func (f *Field) ReviewQueue(ctx context.Context, actor auth.Principal, filter domain.ReviewFilter) ([]domain.ReviewItem, error) {
	if err := requireFieldLead(actor); err != nil {
		return nil, err
	}
	if filter.Limit < 1 || filter.Limit > 101 || filter.Outcome != "" && !validOutcome(filter.Outcome, true) ||
		!optionalFieldText(&filter.Search, equipmentSearchLimit) {
		return nil, domain.ErrBadRequest
	}
	if c := filter.After; c != (domain.ReviewCursor{}) &&
		(c.ID.IsZero() || c.ConfirmedAt.IsZero() || c.Priority < 0 || c.Priority > 4) {
		return nil, domain.ErrBadRequest
	}
	return f.repo.ReviewQueue(ctx, actor, filter)
}
