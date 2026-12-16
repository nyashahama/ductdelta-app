package app

import (
	"context"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (f *Field) Technicians(ctx context.Context, actor auth.Principal) ([]domain.StaffChoice, error) {
	if err := requireFieldLead(actor); err != nil {
		return nil, err
	}
	return f.repo.ListTechnicians(ctx, actor)
}

func (f *Field) OfficeSetup(ctx context.Context, actor auth.Principal, before domain.AssetID, missing bool) (domain.OfficeSetup, error) {
	if err := requireFieldLead(actor); err != nil {
		return domain.OfficeSetup{}, err
	}
	return f.repo.OfficeSetup(ctx, actor, before, missing)
}

func (f *Field) MatchingFamilies(ctx context.Context, actor auth.Principal, manufacturer, model string) ([]domain.EquipmentModel, error) {
	if err := requireFieldLead(actor); err != nil {
		return nil, err
	}
	if !optionalFieldText(&manufacturer, 100) || !optionalFieldText(&model, 100) {
		return nil, domain.ErrValidation
	}
	return f.repo.MatchingFamilies(ctx, actor, manufacturer, model)
}

func (f *Field) OfficeOverview(ctx context.Context, actor auth.Principal) (domain.OfficeOverview, error) {
	if err := requireFieldLead(actor); err != nil {
		return domain.OfficeOverview{}, err
	}
	return f.repo.OfficeOverview(ctx, actor)
}

func (f *Field) ManualContact(ctx context.Context, actor auth.Principal) (domain.ManualContact, error) {
	if err := auth.Require(actor, auth.SearchLibrary, auth.Resource{TenantID: actor.TenantID}); err != nil {
		return domain.ManualContact{}, err
	}
	return f.repo.ManualContact(ctx, actor)
}

func (f *Field) SetManualContact(ctx context.Context, actor auth.Principal, user domain.UserID, version int, requestID string) error {
	if err := auth.Require(actor, auth.ManageUsers, auth.Resource{TenantID: actor.TenantID}); err != nil {
		return err
	}
	if user.IsZero() || version < 0 {
		return domain.ErrValidation
	}
	return f.repo.SetManualContact(ctx, actor, user, version, requestID)
}
