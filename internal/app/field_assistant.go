package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"math"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type FieldAssistant struct {
	library *Library
	repo    *store.Field
	model   llm.FieldModel
	budget  *store.ModelBudget
	drafts  *draftCache
}

func NewFieldAssistant(library *Library, repo *store.Field, model llm.FieldModel, budget *store.ModelBudget) *FieldAssistant {
	return &FieldAssistant{library: library, repo: repo, model: model, budget: budget, drafts: newDraftCache()}
}

func (a *FieldAssistant) Identify(ctx context.Context, actor auth.Principal, key domain.UploadKey, site *domain.SiteID) (domain.Identification, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.Identification{}, err
	}
	if !validFieldPhoto(actor.TenantID, key) {
		return domain.Identification{}, &domain.ValidationError{Fields: []domain.FieldError{{Field: "photo_key", Message: "Choose a photo uploaded to this tenant."}}}
	}
	if a == nil || a.model == nil || a.budget == nil || a.library == nil {
		return domain.Identification{}, fieldAssistantUnavailable()
	}
	if site != nil {
		if _, err := a.repo.GetSite(ctx, actor, *site); err != nil {
			return domain.Identification{}, err
		}
	}
	photo, mime, err := a.library.ReadPhoto(ctx, actor, key)
	if err != nil {
		return domain.Identification{}, err
	}
	reservation, err := a.budget.Reserve(ctx, actor.TenantID, nil, "nameplate", llm.FieldPhotoMaximumUSD)
	if err != nil {
		return domain.Identification{}, fieldAssistantUnavailable()
	}
	fields, usage, err := a.model.IdentifyNameplate(ctx, mime, photo)
	if settleErr := a.settle(ctx, reservation, usage); err != nil || settleErr != nil {
		return domain.Identification{}, fieldAssistantUnavailable()
	}
	fields, confirm := cleanNameplate(fields)
	result, err := a.repo.MatchNameplate(ctx, actor, fields)
	result.NeedsConfirmation = confirm
	return result, err
}

func cleanNameplate(fields domain.NameplateFields) (domain.NameplateFields, bool) {
	confirm := false
	for _, spec := range []struct {
		field    *domain.NameplateField
		limit    int
		required bool
	}{
		{&fields.Manufacturer, 100, true}, {&fields.Model, 100, true}, {&fields.Serial, 100, false},
		{&fields.Refrigerant, 20, false}, {&fields.Voltage, 40, false},
	} {
		f := spec.field
		if !optionalFieldText(f.Value, spec.limit) || math.IsNaN(f.Confidence) || f.Confidence < 0 || f.Confidence > 1 {
			*f = domain.NameplateField{}
			confirm = true
			continue
		}
		f.Value = optionalTrimmed(f.Value)
		if f.Value != nil && f.Confidence < .8 {
			f.Value = nil
			confirm = true
		}
		if spec.required && f.Value == nil {
			confirm = true
		}
	}
	return fields, confirm
}

func (a *FieldAssistant) Draft(ctx context.Context, actor auth.Principal, session domain.SessionID, state domain.State) (domain.FixDraft, error) {
	if a == nil || a.model == nil || a.budget == nil {
		return domain.FixDraft{}, fieldAssistantUnavailable()
	}
	var accepted *domain.Conclusion
	if state.Status == domain.SessionConcluded {
		accepted = state.Conclusion
	}
	evidence, err := json.Marshal(struct {
		Symptom    *domain.Symptom    `json:"symptom"`
		Findings   []domain.Finding   `json:"findings"`
		Conclusion *domain.Conclusion `json:"accepted_conclusion"`
	}{state.Symptom, state.EffectiveFindings(), accepted})
	if err != nil || len(evidence) > 32<<10 {
		return domain.FixDraft{}, fieldAssistantUnavailable()
	}
	key := draftKey{tenant: actor.TenantID, session: session, evidence: sha256.Sum256(evidence)}
	if a.drafts != nil {
		if draft, ok := a.drafts.get(key); ok {
			return draft, nil
		}
	}
	reservation, err := a.budget.Reserve(ctx, actor.TenantID, &session, "draft_fix", llm.FieldDraftMaximumUSD)
	if err != nil {
		return domain.FixDraft{}, fieldAssistantUnavailable()
	}
	draft, usage, err := a.model.DraftFieldFix(ctx, string(evidence))
	if settleErr := a.settle(ctx, reservation, usage); err != nil || settleErr != nil {
		return domain.FixDraft{}, fieldAssistantUnavailable()
	}
	draft.RootCause, draft.Action = strings.TrimSpace(draft.RootCause), strings.TrimSpace(draft.Action)
	if state.Conclusion != nil && state.Status == domain.SessionConcluded {
		draft.RootCause = state.Conclusion.Cause
	}
	if !optionalFieldText(&draft.RootCause, 2000) || !optionalFieldText(&draft.Action, 4000) ||
		validate(validateFixHistory(nil, draft.FaultCodes, draft.PartsUsed, nil)) != nil ||
		!draftReferencesEvidence(draft, string(evidence)) {
		return domain.FixDraft{}, fieldAssistantUnavailable()
	}
	draft = copyDraft(draft)
	if a.drafts != nil {
		a.drafts.put(key, draft)
	}
	return draft, nil
}

func draftReferencesEvidence(draft domain.FixDraft, evidence string) bool {
	evidence = strings.ToUpper(evidence)
	for _, code := range draft.FaultCodes {
		if strings.TrimSpace(code) == "" || !strings.Contains(evidence, strings.ToUpper(code)) {
			return false
		}
	}
	for _, part := range draft.PartsUsed {
		if !strings.Contains(evidence, strings.ToUpper(part.PartNumber)) {
			return false
		}
	}
	return true
}

func (a *FieldAssistant) settle(ctx context.Context, reservation store.CallReservation, usage llm.TurnUsage) error {
	if usage.Model == "" {
		return nil
	}
	record, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err := a.budget.Settle(record, reservation, usage)
	return err
}

func fieldAssistantUnavailable() error {
	return &domain.DegradedError{DegradedFeatures: []string{"nameplate_identification", "fix_draft"}}
}

func (a *FieldAssistant) CanReadNameplate() bool {
	return a != nil && a.model != nil && a.budget != nil && a.library != nil && a.library.objects != nil
}
