package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/observe"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
	"github.com/pgvector/pgvector-go"
)

type SearchStore struct{ pool *pgxpool.Pool }

func NewSearchStore(pool *pgxpool.Pool) *SearchStore { return &SearchStore{pool} }

func (s *SearchStore) RankPages(ctx context.Context, tenant domain.TenantID, req domain.SearchRequest, faults, parts []string, vec []float32) (domain.SearchResult, error) {
	result := domain.SearchResult{Hits: []domain.PageHit{}, FaultCodes: []domain.FaultMatch{}, Parts: []domain.PartMatch{}}
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		params := db.RankSearchPagesParams{Query: req.Query, Kinds: req.Kinds}
		if req.EquipmentModelID != nil {
			params.Models = []pgtype.UUID{{Bytes: *req.EquipmentModelID, Valid: true}}
			if req.ManualLookup {
				result.EquipmentModelID = req.EquipmentModelID
			}
		}
		if len(vec) > 0 {
			// Compiling this interactive ranking statement on every execution costs
			// more than evaluating it with PostgreSQL's expression interpreter.
			if _, err := tx.Exec(ctx, "SET LOCAL jit = off"); err != nil {
				return err
			}
			params.EmbeddingText = pgtype.Text{String: pgvector.NewVector(vec).String(), Valid: true}
		}
		literal := ""
		if req.ManualLookup {
			literal = req.Query
		}
		if literal != "" || len(faults) > 0 {
			rows, err := q.MatchFaultCodes(ctx, db.MatchFaultCodesParams{Tokens: faults, Literal: literal, Models: params.Models, Kinds: req.Kinds})
			if err != nil {
				return err
			}
			for _, r := range rows {
				result.FaultCodes = append(result.FaultCodes, domain.FaultMatch{ID: domain.FaultCodeID(r.ID.Bytes), DocumentID: domain.DocumentID(r.DocumentID.Bytes), PageID: domain.PageID(r.PageID.Bytes), Title: r.Title, PageNumber: int(r.Number), Code: r.Code, Meaning: r.Meaning, ProbableCauses: r.ProbableCauses})
			}
		}
		if literal != "" || len(parts) > 0 {
			rows, err := q.MatchParts(ctx, db.MatchPartsParams{Tokens: parts, Literal: literal, Models: params.Models, Kinds: req.Kinds})
			if err != nil {
				return err
			}
			for _, r := range rows {
				result.Parts = append(result.Parts, domain.PartMatch{ID: domain.PartID(r.ID.Bytes), DocumentID: domain.DocumentID(r.DocumentID.Bytes), PageID: domain.PageID(r.PageID.Bytes), Title: r.Title, PageNumber: int(r.Number), PartNumber: r.PartNumber, Description: r.Description})
			}
		}
		exact, err := q.RankSearchPages(ctx, params)
		if err != nil {
			return err
		}
		seen := map[domain.PageID]bool{}
		appendHits := func(rows []db.RankSearchPagesRow, weight float64) {
			for _, r := range rows {
				id := domain.PageID(r.ID.Bytes)
				if seen[id] || len(result.Hits) >= req.Limit {
					continue
				}
				seen[id] = true
				result.Hits = append(result.Hits, domain.PageHit{PageID: id, DocumentID: domain.DocumentID(r.DocumentID.Bytes), Title: r.Title, PageNumber: int(r.Number), Kind: r.Kind, Snippet: r.Snippet, Score: r.Score * weight})
			}
		}
		appendHits(exact, 1)
		if !req.ManualLookup && req.EquipmentModelID != nil && len(exact) < 5 && len(result.Hits) < req.Limit {
			siblings, err := q.SiblingSearchModels(ctx, params.Models[0])
			if err != nil {
				return err
			}
			if len(siblings) > 0 {
				params.Models = siblings
				other, err := q.RankSearchPages(ctx, params)
				if err != nil {
					return err
				}
				appendHits(other, 0.85)
			}
		}
		return nil
	})
	if err == nil {
		observe.LibrarySearch(len(vec) > 0)
	}
	return result, err
}
