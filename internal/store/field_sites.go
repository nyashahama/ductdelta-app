package store

import (
	"bytes"
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (f *Field) CreateSite(ctx context.Context, actor auth.Principal, input domain.SiteInput) (domain.SiteRecord, bool, error) {
	hash, err := fieldFingerprint(input)
	if err != nil {
		return domain.SiteRecord{}, false, err
	}
	var site domain.SiteRecord
	var created bool
	err = WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		row, err := q.InsertFieldSite(ctx, db.InsertFieldSiteParams{
			ID: pgUUID(input.ID), TenantID: pgUUID(actor.TenantID), Name: input.Name, Address: fieldText(input.Address), CreateFingerprint: hash,
		})
		created = err == nil
		if errors.Is(err, pgx.ErrNoRows) {
			row, err = q.GetFieldSite(ctx, pgUUID(input.ID))
			if errors.Is(err, pgx.ErrNoRows) {
				return domain.ErrConflict
			}
			if err == nil && !bytes.Equal(row.CreateFingerprint, hash) {
				return domain.ErrIdempotencyMismatch
			}
		}
		site = fieldSite(row)
		return err
	})
	return site, created, err
}

func (f *Field) GetSite(ctx context.Context, actor auth.Principal, id domain.SiteID) (domain.SiteRecord, error) {
	var site domain.SiteRecord
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		row, err := db.New(tx).GetFieldSite(ctx, pgUUID(id))
		site = fieldSite(row)
		return fieldNotFound(err)
	})
	return site, err
}

func (f *Field) ListSites(ctx context.Context, actor auth.Principal, filter domain.SiteFilter) ([]domain.SiteRecord, error) {
	items := []domain.SiteRecord{}
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := db.New(tx).ListFieldSites(ctx, db.ListFieldSitesParams{
			BeforeID: pgUUID(filter.Before), Query: filter.Query, PageSize: int64(filter.Limit),
		})
		for _, row := range rows {
			items = append(items, fieldSite(row))
		}
		return err
	})
	return items, err
}

func (f *Field) UpdateSite(ctx context.Context, actor auth.Principal, patch domain.SiteUpdate) (domain.SiteRecord, error) {
	var site domain.SiteRecord
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		request := struct {
			ID      domain.SiteID
			Version int
			Patch   domain.SiteUpdate
		}{patch.ID, patch.Version, patch}
		var err error
		site, _, err = ReplayMutation(ctx, tx, actor, patch.Key, "patch_site", request, func() (domain.SiteRecord, int, error) {
			current, err := q.LockFieldSite(ctx, pgUUID(patch.ID))
			if err != nil {
				return domain.SiteRecord{}, 0, fieldNotFound(err)
			}
			if patch.Version != int(current.Version) {
				return domain.SiteRecord{}, 0, &domain.VersionMismatchError{Current: fieldSite(current)}
			}
			row, err := q.PatchFieldSite(ctx, db.PatchFieldSiteParams{
				ID: current.ID, Name: fieldText(patch.Name), SetAddress: patch.Address.Present, Address: fieldText(patch.Address.Value),
			})
			return fieldSite(row), http.StatusOK, err
		})
		return err
	})
	return site, err
}

func fieldSite(row db.Site) domain.SiteRecord {
	return domain.SiteRecord{
		SiteInput:   domain.SiteInput{ID: domain.SiteID(row.ID.Bytes), Name: row.Name, Address: nullableFieldText(row.Address)},
		ExternalRef: nullableFieldText(row.ExternalRef), Version: int(row.Version),
	}
}

func fieldNotFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ErrNotFound
	}
	return err
}
