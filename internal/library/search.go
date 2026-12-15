package library

import (
	"context"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type SearchRequest = domain.SearchRequest
type SearchResult = domain.SearchResult
type PageHit = domain.PageHit

type queryEmbedder interface {
	Embed(context.Context, string, string) ([]float32, error)
}
type searchRepository interface {
	RankPages(context.Context, domain.TenantID, SearchRequest, []string, []string, []float32) (SearchResult, error)
}
type Searcher struct {
	repo  searchRepository
	embed queryEmbedder
}

func NewSearcher(repo searchRepository, embed queryEmbedder) *Searcher { return &Searcher{repo, embed} }

var faultPattern = regexp.MustCompile(`(?i)\b([A-Z]{1,4}[- ]?\d{1,4}[A-Z]?|ALARM[- ]?\d{1,4}|FAULT[- ]?\d{1,4}|ERR[- ]?\d{1,4})\b`)
var partPattern = regexp.MustCompile(`\b[A-Z0-9-]{5,30}\b`)

func (s *Searcher) Search(ctx context.Context, tenant domain.TenantID, req SearchRequest) (SearchResult, error) {
	req.Query = strings.TrimSpace(req.Query)
	if req.Query == "" || utf8.RuneCountInString(req.Query) > 300 || req.Limit < 0 || req.Limit > 20 || tenant.IsZero() {
		return SearchResult{}, domain.ErrValidation
	}
	for _, kind := range req.Kinds {
		if !slices.Contains([]string{"fault_table", "wiring", "parts", "procedure", "spec", "other"}, kind) {
			return SearchResult{}, domain.ErrValidation
		}
	}
	if req.Limit == 0 {
		req.Limit = 20
	}
	text := strings.ToUpper(req.Query)
	faults := faultPattern.FindAllString(text, -1)
	parts := slices.DeleteFunc(partPattern.FindAllString(text, -1), func(s string) bool {
		return !strings.ContainsAny(s, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") || !strings.ContainsAny(s, "0123456789")
	})
	// In the Library a single identifier is indivisible. E33.2 is not E33.
	// The exact lookup also tries the entire query, including numeric codes.
	if req.ManualLookup && !strings.ContainsFunc(text, unicode.IsSpace) {
		faults, parts = nil, nil
	}
	var vec []float32
	if s.embed != nil {
		v, err := s.embed.Embed(ctx, req.Query, "query")
		if err == nil && len(v) == 1024 {
			var norm float64
			for _, x := range v {
				norm += float64(x) * float64(x)
			}
			if norm > 0 && !math.IsInf(norm, 0) {
				vec = v
			}
		}
		if err := ctx.Err(); err != nil {
			return SearchResult{}, err
		}
	}
	return s.repo.RankPages(ctx, tenant, req, faults, parts, vec)
}
