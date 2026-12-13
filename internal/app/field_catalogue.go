package app

import (
	"context"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (f *Field) EquipmentModels(ctx context.Context, actor auth.Principal, query string) ([]domain.EquipmentModel, error) {
	if err := fieldAccess(actor); err != nil {
		return nil, err
	}
	if !optionalFieldText(&query, equipmentSearchLimit) {
		return nil, domain.ErrBadRequest
	}
	return f.repo.ListEquipmentModels(ctx, actor, strings.TrimSpace(query))
}

func (f *Field) CreateEquipmentModel(ctx context.Context, actor auth.Principal, input domain.EquipmentModelInput) (domain.EquipmentModel, bool, error) {
	if err := auth.Require(actor, auth.ManageSitesAndModels, auth.Resource{TenantID: actor.TenantID}); err != nil {
		return domain.EquipmentModel{}, false, err
	}
	input.Manufacturer = strings.TrimSpace(input.Manufacturer)
	input.Family = strings.TrimSpace(input.Family)
	input.ModelPattern = strings.TrimSpace(input.ModelPattern)
	_, regexErr := regexp.CompilePOSIX(input.ModelPattern)
	fields := validateField(nil, "id", "Must be a UUIDv7.", uuid.UUID(input.ID).Version() == 7)
	fields = validateField(fields, "manufacturer", "Enter a manufacturer up to 100 characters.", input.Manufacturer != "" && optionalFieldText(&input.Manufacturer, 100))
	fields = validateField(fields, "family", "Enter a family up to 100 characters.", input.Family != "" && optionalFieldText(&input.Family, 100))
	fields = validateField(fields, "model_pattern", "Enter a valid model pattern up to 200 characters.", input.ModelPattern != "" && optionalFieldText(&input.ModelPattern, 200) && regexErr == nil)
	kind := input.Kind
	fields = validateField(fields, "kind", "Choose a supported equipment kind.",
		kind == "rooftop" || kind == "split" || kind == "chiller" || kind == "refrigeration" || kind == "other")
	if err := validate(fields); err != nil {
		return domain.EquipmentModel{}, false, err
	}
	return f.repo.CreateEquipmentModel(ctx, actor, input)
}
