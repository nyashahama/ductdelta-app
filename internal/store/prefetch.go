package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

type OfflineBundle struct {
	EquipmentModelID *domain.EquipmentModelID `json:"equipment_model_id,omitempty"`
	Pages            []ManualPage             `json:"pages"`
	FaultCodes       []domain.FaultMatch      `json:"fault_codes"`
	Parts            []domain.PartMatch       `json:"parts"`
}

func (s *SearchStore) Prefetch(ctx context.Context, tid domain.TenantID, ids []domain.AssetID) (OfflineBundle, error) {
	out := OfflineBundle{Pages: []ManualPage{}, FaultCodes: []domain.FaultMatch{}, Parts: []domain.PartMatch{}}
	assets := make([]pgtype.UUID, len(ids))
	for i, id := range ids {
		assets[i] = pgUUID(id)
	}
	err := WithTenantTx(ctx, s.pool, tid.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		if len(assets) == 1 {
			// Keep the asset's model stable while preparing the download.
			model, err := q.PrefetchAssetModel(ctx, assets[0])
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			if !model.Valid {
				return nil
			}
			id := domain.EquipmentModelID(model.Bytes)
			out.EquipmentModelID = &id
		}
		pages, err := q.PrefetchManualPages(ctx, assets)
		if err != nil {
			return err
		}
		if len(pages) == 0 {
			return nil
		}
		// A second document can finish processing during the download. Only
		// send references for pages already selected for this technician.
		pageIDs := make([]pgtype.UUID, len(pages))
		for i, r := range pages {
			pageIDs[i] = r.ID
			out.Pages = append(out.Pages, ManualPage{ID: r.ID.String(), DocumentID: r.DocumentID.String(), DocumentTitle: r.Title, Number: int(r.Number), Kind: r.Kind, Text: r.Text, ImageKey: r.ImageKey, Warnings: r.Warnings})
		}
		codes, err := q.PrefetchFaultCodes(ctx, pageIDs)
		if err != nil {
			return err
		}
		for _, r := range codes {
			out.FaultCodes = append(out.FaultCodes, domain.FaultMatch{ID: domain.FaultCodeID(r.ID.Bytes), Code: r.Code, Meaning: r.Meaning, ProbableCauses: r.ProbableCauses, PageID: domain.PageID(r.PageID.Bytes), PageNumber: int(r.Number), DocumentID: domain.DocumentID(r.DocumentID.Bytes), Title: r.Title})
		}
		parts, err := q.PrefetchParts(ctx, pageIDs)
		if err != nil {
			return err
		}
		for _, r := range parts {
			out.Parts = append(out.Parts, domain.PartMatch{
				ID: domain.PartID(r.ID.Bytes), PartNumber: r.PartNumber, Description: r.Description,
				PageID: domain.PageID(r.PageID.Bytes), PageNumber: int(r.Number),
				DocumentID: domain.DocumentID(r.DocumentID.Bytes), Title: r.Title,
			})
		}
		return nil
	})
	return out, err
}
