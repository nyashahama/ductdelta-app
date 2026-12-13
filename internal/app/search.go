package app

import (
	"context"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type ManualSearch struct {
	Reader interface {
		Search(context.Context, domain.TenantID, domain.SearchRequest) (domain.SearchResult, error)
	}
	Bundles interface {
		Prefetch(context.Context, domain.TenantID, []domain.AssetID) (store.OfflineBundle, error)
	}
	Signer interface {
		PresignGet(context.Context, string, time.Duration) (string, error)
	}
}

func (s *ManualSearch) Search(ctx context.Context, p auth.Principal, req domain.SearchRequest) (domain.SearchResult, error) {
	if err := auth.Require(p, auth.SearchLibrary, auth.Resource{TenantID: p.TenantID}); err != nil {
		return domain.SearchResult{}, err
	}
	req.ManualLookup = true
	return s.Reader.Search(ctx, p.TenantID, req)
}
func (s *ManualSearch) Prefetch(ctx context.Context, p auth.Principal, ids []domain.AssetID) (store.OfflineBundle, error) {
	if err := auth.Require(p, auth.SearchLibrary, auth.Resource{TenantID: p.TenantID}); err != nil {
		return store.OfflineBundle{}, err
	}
	if len(ids) < 1 || len(ids) > 50 {
		return store.OfflineBundle{}, domain.ErrValidation
	}
	bundle, err := s.Bundles.Prefetch(ctx, p.TenantID, ids)
	if err != nil {
		return store.OfflineBundle{}, err
	}
	for i := range bundle.Pages {
		page := &bundle.Pages[i]
		if page.ImageKey != domain.PageImageKey(p.TenantID.String(), page.DocumentID, page.Number) {
			return store.OfflineBundle{}, domain.ErrNotFound
		}
		if s.Signer == nil {
			return store.OfflineBundle{}, domain.ErrDegraded
		}
		page.ImageURL, err = s.Signer.PresignGet(ctx, page.ImageKey, 10*time.Minute)
		if err != nil {
			return store.OfflineBundle{}, domain.ErrDegraded
		}
	}
	return bundle, nil
}
