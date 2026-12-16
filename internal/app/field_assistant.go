package app

import (
	"context"
	"math"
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
}

func NewFieldAssistant(library *Library, repo *store.Field, model llm.FieldModel, budget *store.ModelBudget) *FieldAssistant {
	return &FieldAssistant{library: library, repo: repo, model: model, budget: budget}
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
	return &domain.DegradedError{DegradedFeatures: []string{"nameplate_identification"}}
}

func (a *FieldAssistant) CanReadNameplate() bool {
	return a != nil && a.model != nil && a.budget != nil && a.library != nil && a.library.objects != nil
}
