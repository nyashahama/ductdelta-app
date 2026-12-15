package app

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func fieldAccess(actor auth.Principal) error {
	return auth.Require(actor, auth.ViewAssets, auth.Resource{TenantID: actor.TenantID})
}

// recordFieldAssets covers what a technician records while identifying a unit
// on site: new sites, and new or corrected assets. Editing a site stays lead-only.
func recordFieldAssets(actor auth.Principal) error {
	return auth.Require(actor, auth.RecordFieldAssets, auth.Resource{TenantID: actor.TenantID})
}

func (f *Field) CreateSite(ctx context.Context, actor auth.Principal, input domain.SiteInput) (domain.SiteRecord, bool, error) {
	if err := recordFieldAssets(actor); err != nil {
		return domain.SiteRecord{}, false, err
	}
	input.Name = strings.TrimSpace(input.Name)
	fields := validateField(nil, "id", "Must be a UUIDv7.", uuid.UUID(input.ID).Version() == 7)
	fields = validateField(fields, "name", "Enter a site name up to 200 characters.", input.Name != "" && optionalFieldText(&input.Name, 200))
	fields = validateField(fields, "address", "Use at most 500 characters.", optionalFieldText(input.Address, 500))
	if err := validate(fields); err != nil {
		return domain.SiteRecord{}, false, err
	}
	return f.repo.CreateSite(ctx, actor, input)
}

func (f *Field) Site(ctx context.Context, actor auth.Principal, id domain.SiteID) (domain.SiteRecord, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.SiteRecord{}, err
	}
	return f.repo.GetSite(ctx, actor, id)
}

func (f *Field) Sites(ctx context.Context, actor auth.Principal, filter domain.SiteFilter) ([]domain.SiteRecord, error) {
	if err := fieldAccess(actor); err != nil {
		return nil, err
	}
	if filter.Limit < 1 || filter.Limit > 101 || !optionalFieldText(&filter.Query, 200) {
		return nil, domain.ErrBadRequest
	}
	return f.repo.ListSites(ctx, actor, filter)
}

func (f *Field) UpdateSite(ctx context.Context, actor auth.Principal, patch domain.SiteUpdate) (domain.SiteRecord, error) {
	if err := auth.Require(actor, auth.ManageSitesAndModels, auth.Resource{TenantID: actor.TenantID}); err != nil {
		return domain.SiteRecord{}, err
	}
	fields := validateField(nil, "body", "Provide a name or address.", patch.Name != nil || patch.Address.Present)
	if patch.Name != nil {
		name := strings.TrimSpace(*patch.Name)
		patch.Name = &name
		fields = validateField(fields, "name", "Enter a site name up to 200 characters.", name != "" && optionalFieldText(&name, 200))
	}
	fields = validateField(fields, "address", "Use at most 500 characters.", optionalFieldText(patch.Address.Value, 500))
	if err := validate(fields); err != nil {
		return domain.SiteRecord{}, err
	}
	return f.repo.UpdateSite(ctx, actor, patch)
}

func (f *Field) CreateAsset(ctx context.Context, actor auth.Principal, input domain.AssetInput) (domain.AssetRecord, bool, error) {
	if err := normalizeAssetInput(actor, &input); err != nil {
		return domain.AssetRecord{}, false, err
	}
	var created bool
	record, err := applyWithVerifiedMedia(ctx, f.media, actor, func() (domain.AssetRecord, error) {
		record, wasCreated, err := f.repo.CreateAsset(ctx, actor, input)
		created = wasCreated
		return record, err
	})
	return record, created, err
}

func (f *Field) ConfirmAssetForJob(ctx context.Context, actor auth.Principal, action domain.JobAction, input domain.AssetInput) (domain.JobRecord, error) {
	if err := normalizeAssetInput(actor, &input); err != nil {
		return domain.JobRecord{}, err
	}
	return applyWithVerifiedMedia(ctx, f.media, actor, func() (domain.JobRecord, error) {
		return f.repo.ConfirmAssetForJob(ctx, actor, action, input)
	})
}

func normalizeAssetInput(actor auth.Principal, input *domain.AssetInput) error {
	if err := recordFieldAssets(actor); err != nil {
		return err
	}
	input.ManufacturerText = strings.TrimSpace(input.ManufacturerText)
	input.ModelText = strings.TrimSpace(input.ModelText)
	input.Serial = optionalTrimmed(input.Serial)
	fields := validateField(nil, "id", "Must be a UUIDv7.", uuid.UUID(input.ID).Version() == 7)
	fields = validateField(fields, "site_id", "Select a site.", !input.SiteID.IsZero())
	fields = validateAssetFields(fields, &input.ManufacturerText, &input.ModelText, input.Serial, input.Refrigerant, input.Voltage, input.InstalledOn)
	if input.NameplatePhotoKey != nil {
		fields = validateField(fields, "nameplate_photo_key", "Use a photo uploaded to this tenant.", validFieldPhoto(actor.TenantID, *input.NameplatePhotoKey))
	}
	return validate(fields)
}

func (f *Field) Asset(ctx context.Context, actor auth.Principal, id domain.AssetID) (domain.AssetDetail, error) {
	if err := fieldAccess(actor); err != nil {
		return domain.AssetDetail{}, err
	}
	return f.repo.GetAsset(ctx, actor, id)
}

func (f *Field) Nameplate(ctx context.Context, actor auth.Principal, id domain.AssetID) ([]byte, string, error) {
	if err := fieldAccess(actor); err != nil {
		return nil, "", err
	}
	key, uploader, err := f.repo.GetNameplate(ctx, actor, id)
	if err != nil {
		return nil, "", err
	}
	if !validFieldPhoto(actor.TenantID, key) || uploader.IsZero() {
		return nil, "", domain.ErrNotFound
	}
	if f.media == nil {
		return nil, "", mediaUnavailable()
	}
	return f.media.readReferencedPhoto(ctx, actor, uploader, key)
}

func (f *Field) Assets(ctx context.Context, actor auth.Principal, filter domain.AssetFilter) ([]domain.AssetRecord, error) {
	if err := fieldAccess(actor); err != nil {
		return nil, err
	}
	if filter.Limit < 1 || filter.Limit > 101 || !optionalFieldText(&filter.Query, equipmentSearchLimit) {
		return nil, domain.ErrBadRequest
	}
	if filter.Manufacturer != "" || filter.Serial != "" {
		filter.Manufacturer, filter.Serial = strings.TrimSpace(filter.Manufacturer), strings.TrimSpace(filter.Serial)
		if filter.Manufacturer == "" || filter.Serial == "" ||
			!optionalFieldText(&filter.Manufacturer, 100) || !optionalFieldText(&filter.Serial, 100) {
			return nil, domain.ErrBadRequest
		}
	}
	filter.Query = strings.TrimSpace(filter.Query)
	return f.repo.ListAssets(ctx, actor, filter)
}

func (f *Field) UpdateAsset(ctx context.Context, actor auth.Principal, patch domain.AssetUpdate) (domain.AssetRecord, error) {
	if err := recordFieldAssets(actor); err != nil {
		return domain.AssetRecord{}, err
	}
	fields := validateField(nil, "body", "Provide a field to edit.",
		patch.SiteID != nil || patch.EquipmentModelID.Present || patch.ManufacturerText != nil || patch.ModelText != nil ||
			patch.Serial.Present || patch.Refrigerant.Present || patch.Voltage.Present || patch.InstalledOn.Present)
	fields = validateAssetFields(fields, patch.ManufacturerText, patch.ModelText, patch.Serial.Value, patch.Refrigerant.Value, patch.Voltage.Value, patch.InstalledOn.Value)
	if err := validate(fields); err != nil {
		return domain.AssetRecord{}, err
	}
	patch.Serial.Value = optionalTrimmed(patch.Serial.Value)
	return f.repo.UpdateAsset(ctx, actor, patch)
}

func validateAssetFields(fields []domain.FieldError, manufacturer, model, serial, refrigerant, voltage, installed *string) []domain.FieldError {
	for _, item := range []struct {
		name     string
		value    *string
		limit    int
		required bool
	}{
		{"manufacturer_text", manufacturer, 100, true}, {"model_text", model, 100, true},
		{"serial", serial, 100, false}, {"refrigerant", refrigerant, 20, false}, {"voltage", voltage, 40, false},
	} {
		valid := optionalFieldText(item.value, item.limit) && (!item.required || item.value == nil || strings.TrimSpace(*item.value) != "")
		fields = validateField(fields, item.name, "Enter a value within the field limit.", valid)
	}
	if installed != nil {
		_, err := time.Parse(time.DateOnly, *installed)
		fields = validateField(fields, "installed_on", "Enter a date in YYYY-MM-DD format.", err == nil && len(*installed) == len(time.DateOnly) && !strings.HasPrefix(*installed, "0000"))
	}
	return fields
}

func optionalTrimmed(value *string) *string {
	if value == nil {
		return nil
	}
	s := strings.TrimSpace(*value)
	if s == "" {
		return nil
	}
	return &s
}

func validFieldPhoto(tenant domain.TenantID, key domain.UploadKey) bool {
	s := string(key)
	prefix := "t/" + tenant.String() + "/"
	return len(s) > len(prefix) && len(s) <= 300 && strings.HasPrefix(s, prefix) &&
		!strings.ContainsRune(s, 0)
}
