package store

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (s *LibraryStore) UploadModel(ctx context.Context, tenant domain.TenantID, id domain.EquipmentModelID) (domain.EquipmentModel, error) {
	var model domain.EquipmentModel
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		row, err := db.New(tx).CatalogueModelByID(ctx, pgUUID(id))
		if err != nil {
			return fieldNotFound(err)
		}
		model = equipmentModel(row)
		return nil
	})
	return model, err
}

func (f *Field) ListEquipmentModels(ctx context.Context, actor auth.Principal, query string) ([]domain.EquipmentModel, error) {
	items := []domain.EquipmentModel{}
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := db.New(tx).ListEquipmentCatalogue(ctx, query)
		for _, row := range rows {
			items = append(items, equipmentModel(db.CatalogueModelByIDRow(row)))
		}
		return err
	})
	return items, err
}

func (f *Field) CreateEquipmentModel(ctx context.Context, actor auth.Principal, input domain.EquipmentModelInput) (domain.EquipmentModel, bool, error) {
	var model domain.EquipmentModel
	var created bool
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		row, err := q.CatalogueModelByID(ctx, pgUUID(input.ID))
		if err == nil {
			model, err = replayEquipmentModel(row, input)
			return err
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err := q.InsertCatalogueManufacturer(ctx, input.Manufacturer); err != nil {
			return err
		}
		manufacturer, err := q.CatalogueManufacturer(ctx, input.Manufacturer)
		if err != nil {
			return err
		}
		id, err := q.InsertCatalogueModel(ctx, db.InsertCatalogueModelParams{
			ID: pgUUID(input.ID), ManufacturerID: manufacturer, Family: input.Family, ModelPattern: input.ModelPattern, Kind: input.Kind,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			row, err = q.CatalogueModelByID(ctx, pgUUID(input.ID))
			if err == nil {
				model, err = replayEquipmentModel(row, input)
				return err
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			natural, err := q.CatalogueModelByFamily(ctx, db.CatalogueModelByFamilyParams{
				ManufacturerID: manufacturer, Family: input.Family,
			})
			if err != nil {
				return fieldNotFound(err)
			}
			if natural.Kind != input.Kind || natural.ModelPattern != input.ModelPattern {
				return &domain.ConflictError{Current: equipmentModel(db.CatalogueModelByIDRow(natural))}
			}
			model = equipmentModel(db.CatalogueModelByIDRow(natural))
			return nil
		}
		if problem, ok := errors.AsType[*pgconn.PgError](err); ok && problem.Code == "2201B" {
			return &domain.ValidationError{Fields: []domain.FieldError{{Field: "model_pattern", Message: "Enter a valid model pattern up to 200 characters."}}}
		}
		if err != nil {
			return err
		}
		row, err = q.CatalogueModelByID(ctx, id)
		model, created = equipmentModel(row), true
		return err
	})
	return model, created, err
}

func replayEquipmentModel(row db.CatalogueModelByIDRow, input domain.EquipmentModelInput) (domain.EquipmentModel, error) {
	if !strings.EqualFold(row.Manufacturer, input.Manufacturer) || row.Family != input.Family ||
		row.ModelPattern != input.ModelPattern || row.Kind != input.Kind {
		return domain.EquipmentModel{}, domain.ErrIdempotencyMismatch
	}
	return equipmentModel(row), nil
}

func equipmentModel(row db.CatalogueModelByIDRow) domain.EquipmentModel {
	return domain.EquipmentModel{
		ID: domain.EquipmentModelID(row.ID.Bytes), Manufacturer: row.Manufacturer, Family: row.Family, Kind: row.Kind,
	}
}

// Match a non-empty prefix of the printed model. Both automatic matching
// and an explicit catalogue choice must agree with the nameplate.
func modelMatches(pattern, model string) bool {
	re, err := regexp.CompilePOSIX("^(" + pattern + ")")
	if err != nil {
		return false
	}
	match := re.FindStringIndex(strings.ToUpper(strings.TrimSpace(model)))
	return match != nil && match[1] > 0
}

func matchEquipmentModel(ctx context.Context, q *db.Queries, manufacturer, model string) (*domain.EquipmentModel, error) {
	rows, err := q.CatalogueModelsForManufacturer(ctx, manufacturer)
	if err != nil {
		return nil, err
	}
	bestLength := 0
	var best *domain.EquipmentModel
	for _, row := range rows {
		if len(row.ModelPattern) > bestLength && modelMatches(row.ModelPattern, model) {
			found := equipmentModel(db.CatalogueModelByIDRow(row))
			best, bestLength = &found, len(row.ModelPattern)
		}
	}
	return best, nil
}

func (f *Field) MatchNameplate(ctx context.Context, actor auth.Principal, fields domain.NameplateFields) (domain.Identification, error) {
	result := domain.Identification{Fields: fields}
	if fields.Manufacturer.Value == nil {
		return result, nil
	}
	manufacturer := *fields.Manufacturer.Value
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		if fields.Model.Value != nil {
			match, err := matchEquipmentModel(ctx, q, manufacturer, *fields.Model.Value)
			if err != nil {
				return err
			}
			result.EquipmentModel = match
		}
		if fields.Serial.Value == nil {
			return nil
		}
		assetID, err := q.FindAssetBySerial(ctx, db.FindAssetBySerialParams{
			Manufacturer: manufacturer, Serial: fieldText(fields.Serial.Value),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		asset, err := q.GetFieldAsset(ctx, assetID)
		if err == nil {
			record := fieldAsset(asset)
			result.ExistingAsset = &record
		}
		return err
	})
	return result, err
}
