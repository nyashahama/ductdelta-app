package store

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (f *Field) CreateAsset(ctx context.Context, actor auth.Principal, input domain.AssetInput) (domain.AssetRecord, bool, error) {
	var asset domain.AssetRecord
	var created bool
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		var err error
		asset, created, err = createFieldAsset(ctx, tx, db.New(tx), actor, input)
		return err
	})
	return asset, created, err
}

func createFieldAsset(ctx context.Context, tx pgx.Tx, q *db.Queries, actor auth.Principal, input domain.AssetInput) (domain.AssetRecord, bool, error) {
	var none domain.AssetRecord
	hash, err := fieldFingerprint(input)
	if err != nil {
		return none, false, err
	}
	date, err := fieldDate(input.InstalledOn)
	if err != nil {
		return none, false, err
	}
	row, err := q.GetFieldAsset(ctx, pgUUID(input.ID))
	if err == nil {
		asset, err := replayAsset(row, hash)
		return asset, false, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return none, false, err
	}
	if input.EquipmentModelID == nil {
		match, err := matchEquipmentModel(ctx, q, input.ManufacturerText, input.ModelText)
		if err != nil {
			return none, false, err
		}
		if match != nil {
			input.EquipmentModelID = &match.ID
		}
	}
	if err := checkAssetLinks(ctx, q, pgUUID(input.SiteID), nullableFieldID(input.EquipmentModelID), input.ManufacturerText, input.ModelText); err != nil {
		return none, false, err
	}
	var photo pgtype.Text
	if input.NameplatePhotoKey != nil {
		photo = pgtype.Text{String: string(*input.NameplatePhotoKey), Valid: true}
	}
	id, err := q.InsertFieldAsset(ctx, db.InsertFieldAssetParams{
		ID: pgUUID(input.ID), TenantID: pgUUID(actor.TenantID), SiteID: pgUUID(input.SiteID),
		EquipmentModelID: nullableFieldID(input.EquipmentModelID), ManufacturerText: input.ManufacturerText,
		ModelText: input.ModelText, Serial: fieldText(input.Serial), Refrigerant: fieldText(input.Refrigerant),
		Voltage: fieldText(input.Voltage), InstalledOn: date, NameplatePhotoKey: photo, CreateFingerprint: hash,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		asset, err := assetInsertConflict(ctx, q, input, hash)
		return asset, false, err
	}
	if err != nil {
		return none, false, err
	}
	if photo.Valid {
		if err := referenceUploads(ctx, tx, actor.UserID, "photo", []domain.UploadKey{*input.NameplatePhotoKey}); err != nil {
			return none, false, err
		}
	}
	row, err = q.GetFieldAsset(ctx, id)
	return fieldAsset(row), err == nil, err
}

func replayAsset(row db.GetFieldAssetRow, hash []byte) (domain.AssetRecord, error) {
	if !bytes.Equal(row.Asset.CreateFingerprint, hash) {
		return domain.AssetRecord{}, domain.ErrIdempotencyMismatch
	}
	return fieldAsset(row), nil
}

func assetInsertConflict(ctx context.Context, q *db.Queries, input domain.AssetInput, hash []byte) (domain.AssetRecord, error) {
	row, err := q.GetFieldAsset(ctx, pgUUID(input.ID))
	if err == nil {
		return replayAsset(row, hash)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return domain.AssetRecord{}, err
	}
	if input.Serial == nil {
		return domain.AssetRecord{}, domain.ErrConflict
	}
	id, err := q.FindAssetBySerial(ctx, db.FindAssetBySerialParams{
		Manufacturer: input.ManufacturerText, Serial: fieldText(input.Serial),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.AssetRecord{}, domain.ErrConflict
	}
	if err != nil {
		return domain.AssetRecord{}, err
	}
	row, err = q.GetFieldAsset(ctx, id)
	if err != nil {
		return domain.AssetRecord{}, err
	}
	return domain.AssetRecord{}, &domain.ConflictError{Current: fieldAsset(row)}
}

func checkAssetLinks(ctx context.Context, q *db.Queries, site, model pgtype.UUID, manufacturer, nameplate string) error {
	if site.Valid {
		if _, err := q.GetFieldSite(ctx, site); err != nil {
			return fieldNotFound(err)
		}
	}
	if model.Valid {
		family, err := q.CatalogueModelByID(ctx, model)
		if err != nil {
			return fieldNotFound(err)
		}
		if !strings.EqualFold(manufacturer, family.Manufacturer) || !modelMatches(family.ModelPattern, nameplate) {
			return &domain.ValidationError{Fields: []domain.FieldError{{
				Field: "equipment_model_id", Message: "Select a family that matches the manufacturer and model on the nameplate.",
			}}}
		}
	}
	return nil
}

func (f *Field) GetAsset(ctx context.Context, actor auth.Principal, id domain.AssetID) (domain.AssetDetail, error) {
	var detail domain.AssetDetail
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		row, err := q.GetFieldAsset(ctx, pgUUID(id))
		if err != nil {
			return fieldNotFound(err)
		}
		detail.AssetRecord = fieldAsset(row)
		detail.History = []domain.AssetHistory{}
		rows, err := q.ListAssetHistory(ctx, pgUUID(id))
		for _, item := range rows {
			entry := domain.AssetHistory{
				JobID: domain.JobID(item.JobID.Bytes), OpenedAt: item.OpenedAt.Time.UTC(), Status: domain.JobStatus(item.Status),
				ReportedFault: nullableFieldText(item.ReportedFault),
			}
			jobResource := auth.Resource{TenantID: actor.TenantID, OwnerID: domain.UserID(item.JobOwner.Bytes)}
			entry.CanOpenJob = auth.Require(actor, auth.UseOwnJobs, jobResource) == nil || auth.Require(actor, auth.ViewTenantJobs, jobResource) == nil
			if entry.CanOpenJob || item.ConfirmedBy.Bytes == actor.UserID {
				entry.FixRecordID = fieldID[domain.FixRecordID](item.FixRecordID)
			}
			if entry.CanOpenJob {
				entry.JobVersion = int(item.JobVersion)
				entry.SessionID = fieldID[domain.SessionID](item.SessionID)
			}
			if item.RootCause != "" {
				entry.RootCause = &item.RootCause
			}
			if item.Outcome != "" {
				outcome := domain.Outcome(item.Outcome)
				entry.Outcome = &outcome
			}
			if item.OutcomeSource.Valid {
				source := domain.OutcomeSource(item.OutcomeSource.String)
				entry.OutcomeSource = &source
			}
			detail.History = append(detail.History, entry)
		}
		return err
	})
	return detail, err
}

// GetNameplate resolves the original uploader from the confirmed unit. The
// caller provides only an asset ID. Session and unattached uploads stay private.
func (f *Field) GetNameplate(ctx context.Context, actor auth.Principal, id domain.AssetID) (domain.UploadKey, domain.UserID, error) {
	var key string
	var uploader pgtype.UUID
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		return fieldNotFound(tx.QueryRow(ctx, `SELECT u.key, u.uploaded_by
			FROM assets a JOIN uploads u ON u.tenant_id = a.tenant_id AND u.key = a.nameplate_photo_key
			WHERE a.id = $1 AND u.kind = 'photo' AND u.referenced_at IS NOT NULL
			  AND u.purged_at IS NULL AND u.uploaded_by IS NOT NULL`, pgUUID(id)).Scan(&key, &uploader))
	})
	return domain.UploadKey(key), domain.UserID(uploader.Bytes), err
}

func (f *Field) ListAssets(ctx context.Context, actor auth.Principal, filter domain.AssetFilter) ([]domain.AssetRecord, error) {
	items := []domain.AssetRecord{}
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		params := db.ListFieldAssetsParams{
			BeforeID: pgUUID(filter.Before), SiteFilter: pgUUID(filter.Site), Query: filter.Query, PageSize: int64(filter.Limit),
		}
		if filter.Serial != "" {
			// Use the same tenant-scoped key as photo identification and create conflicts.
			id, err := q.FindAssetBySerial(ctx, db.FindAssetBySerialParams{
				Manufacturer: filter.Manufacturer, Serial: fieldText(&filter.Serial),
			})
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			params.SelectedIds = []pgtype.UUID{id}
		}
		rows, err := q.ListFieldAssets(ctx, params)
		for _, row := range rows {
			items = append(items, fieldAsset(db.GetFieldAssetRow(row)))
		}
		return err
	})
	return items, err
}

func (f *Field) UpdateAsset(ctx context.Context, actor auth.Principal, patch domain.AssetUpdate) (domain.AssetRecord, error) {
	date, err := fieldDate(patch.InstalledOn.Value)
	if err != nil {
		return domain.AssetRecord{}, err
	}
	var updated domain.AssetRecord
	err = WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		request := struct {
			ID      domain.AssetID
			Version int
			Patch   domain.AssetUpdate
		}{patch.ID, patch.Version, patch}
		updated, _, err = ReplayMutation(ctx, tx, actor, patch.Key, "patch_asset", request, func() (domain.AssetRecord, int, error) {
			current, err := q.LockFieldAsset(ctx, pgUUID(patch.ID))
			if err != nil {
				return domain.AssetRecord{}, 0, fieldNotFound(err)
			}
			if patch.Version != int(current.Version) {
				row, err := q.GetFieldAsset(ctx, current.ID)
				if err != nil {
					return domain.AssetRecord{}, 0, err
				}
				return domain.AssetRecord{}, 0, &domain.VersionMismatchError{Current: fieldAsset(row)}
			}
			manufacturer, nameplate := current.ManufacturerText, current.ModelText
			if patch.ManufacturerText != nil {
				manufacturer = *patch.ManufacturerText
			}
			if patch.ModelText != nil {
				nameplate = *patch.ModelText
			}
			changed := !strings.EqualFold(manufacturer, current.ManufacturerText) || !strings.EqualFold(nameplate, current.ModelText)
			if changed && !patch.EquipmentModelID.Present {
				match, err := matchEquipmentModel(ctx, q, manufacturer, nameplate)
				if err != nil {
					return domain.AssetRecord{}, 0, err
				}
				patch.EquipmentModelID.Present = true
				if match != nil {
					patch.EquipmentModelID.Value = &match.ID
				}
			}
			site, model := nullableFieldID(patch.SiteID), nullableFieldID(patch.EquipmentModelID.Value)
			if err := checkAssetLinks(ctx, q, site, model, manufacturer, nameplate); err != nil {
				return domain.AssetRecord{}, 0, err
			}
			err = q.PatchFieldAsset(ctx, db.PatchFieldAssetParams{
				ID: current.ID, SiteID: site, SetEquipment: patch.EquipmentModelID.Present, EquipmentID: model,
				Manufacturer: fieldText(patch.ManufacturerText), Model: fieldText(patch.ModelText),
				SetSerial: patch.Serial.Present, Serial: fieldText(patch.Serial.Value),
				SetRefrigerant: patch.Refrigerant.Present, Refrigerant: fieldText(patch.Refrigerant.Value),
				SetVoltage: patch.Voltage.Present, Voltage: fieldText(patch.Voltage.Value),
				SetInstalled: patch.InstalledOn.Present, InstalledOn: date,
			})
			if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.ConstraintName == "assets_unique_serial" {
				return domain.AssetRecord{}, 0, domain.ErrConflict
			}
			if err != nil {
				return domain.AssetRecord{}, 0, err
			}
			row, err := q.GetFieldAsset(ctx, current.ID)
			return fieldAsset(row), http.StatusOK, err
		})
		return err
	})
	return updated, err
}

func fieldDate(raw *string) (pgtype.Date, error) {
	if raw == nil {
		return pgtype.Date{}, nil
	}
	d, err := time.Parse(time.DateOnly, *raw)
	return pgtype.Date{Time: d, Valid: err == nil}, err
}

func fieldAsset(row db.GetFieldAssetRow) domain.AssetRecord {
	a := row.Asset
	asset := domain.AssetRecord{
		AssetInput: domain.AssetInput{
			ID: domain.AssetID(a.ID.Bytes), SiteID: domain.SiteID(a.SiteID.Bytes),
			EquipmentModelID: fieldID[domain.EquipmentModelID](a.EquipmentModelID), ManufacturerText: a.ManufacturerText, ModelText: a.ModelText,
			Serial: nullableFieldText(a.Serial), Refrigerant: nullableFieldText(a.Refrigerant), Voltage: nullableFieldText(a.Voltage),
		},
		SiteName: row.SiteName, SiteAddress: nullableFieldText(row.SiteAddress), SiteVersion: int(row.SiteVersion),
		HasManuals: row.HasManuals, ExternalRef: nullableFieldText(a.ExternalRef), Version: int(a.Version),
	}
	if a.NameplatePhotoKey.Valid {
		key := domain.UploadKey(a.NameplatePhotoKey.String)
		asset.NameplatePhotoKey = &key
	}
	if a.InstalledOn.Valid {
		date := a.InstalledOn.Time.Format(time.DateOnly)
		asset.InstalledOn = &date
	}
	if asset.EquipmentModelID != nil {
		asset.EquipmentModel = &domain.EquipmentModel{
			ID: *asset.EquipmentModelID, Manufacturer: row.Manufacturer, Family: row.Family, Kind: row.Kind,
		}
	}
	return asset
}
