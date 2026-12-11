package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

type OfflineBundle struct {
	Pages      []ManualPage        `json:"pages"`
	FaultCodes []domain.FaultMatch `json:"fault_codes"`
}

func (s *SearchStore) Prefetch(ctx context.Context, tid domain.TenantID, ids []domain.AssetID) (OfflineBundle, error) {
	out := OfflineBundle{Pages: []ManualPage{}, FaultCodes: []domain.FaultMatch{}}
	assets := make([]pgtype.UUID, len(ids))
	for i, id := range ids {
		assets[i] = pgUUID(id)
	}
	err := WithTenantTx(ctx, s.pool, tid.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		pages, err := q.PrefetchManualPages(ctx, assets)
		if err != nil {
			return err
		}
		for _, r := range pages {
			out.Pages = append(out.Pages, ManualPage{ID: r.ID.String(), DocumentID: r.DocumentID.String(), DocumentTitle: r.Title, Number: int(r.Number), Kind: r.Kind, Text: r.Text, ImageKey: r.ImageKey, Warnings: r.Warnings})
		}
		codes, err := q.PrefetchFaultCodes(ctx, assets)
		if err != nil {
			return err
		}
		for _, r := range codes {
			out.FaultCodes = append(out.FaultCodes, domain.FaultMatch{ID: domain.FaultCodeID(r.ID.Bytes), Code: r.Code, Meaning: r.Meaning, ProbableCauses: r.ProbableCauses, PageID: domain.PageID(r.PageID.Bytes), PageNumber: int(r.Number), DocumentID: domain.DocumentID(r.DocumentID.Bytes), Title: r.Title})
		}
		return nil
	})
	return out, err
}
