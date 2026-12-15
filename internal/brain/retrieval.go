package brain

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type LibraryRetrieval struct {
	repo   *store.Sessions
	search *library.Searcher
}

func NewRetrieval(repo *store.Sessions, search *library.Searcher) *LibraryRetrieval {
	return &LibraryRetrieval{repo: repo, search: search}
}

func (r *LibraryRetrieval) Call(ctx context.Context, tenant domain.TenantID, unit Context, call llm.ToolCall) (ToolResult, error) {
	switch call.Name {
	case "lookup_fault_code", "search_manual":
		return r.searchPages(ctx, tenant, unit, call)
	case "read_pages":
		var input struct {
			PageIDs       []domain.PageID `json:"page_ids"`
			IncludeImages *bool           `json:"include_images,omitempty"`
		}
		if json.Unmarshal(call.Input, &input) != nil || len(input.PageIDs) < 1 || len(input.PageIDs) > 4 {
			return ToolResult{}, domain.ErrValidation
		}
		pages, err := r.repo.BrainPages(ctx, tenant, unit.EquipmentModelID, input.PageIDs)
		if err != nil {
			return ToolResult{}, err
		}
		result, err := toolResult("pages", pages, pageSources(pages))
		if input.IncludeImages == nil || *input.IncludeImages {
			for _, page := range pages {
				if page.ImageKey != "" && (input.IncludeImages != nil || page.Kind == "wiring") {
					result.ImageKeys = append(result.ImageKeys, string(page.ImageKey))
				}
			}
		}
		return result, err
	case "search_prior_fixes":
		var input struct {
			Query string `json:"query"`
		}
		if json.Unmarshal(call.Input, &input) != nil || !toolQuery(input.Query, 200) {
			return ToolResult{}, domain.ErrValidation
		}
		fixes, err := r.repo.BrainFixes(ctx, tenant, unit.EquipmentModelID, unit.AssetID, input.Query)
		if err != nil {
			return ToolResult{}, err
		}
		sources := map[domain.SourceRef]domain.SourceMeta{}
		for _, fix := range fixes {
			ref, meta := fix.Source()
			sources[ref] = meta
		}
		return toolResult("fixes", fixes, sources)
	case "asset_history":
		jobs, err := r.repo.BrainHistory(ctx, tenant, unit.AssetID)
		if err != nil {
			return ToolResult{}, err
		}
		sources := map[domain.SourceRef]domain.SourceMeta{}
		for _, job := range jobs {
			if job.FixID != nil {
				ref, meta := (store.BrainFix{ID: *job.FixID, ConfirmedAt: job.ConfirmedAt, RootCause: job.RootCause, Action: job.Action, Symptom: job.Symptom}).Source()
				sources[ref] = meta
			}
		}
		return toolResult("jobs", jobs, sources)
	default:
		return ToolResult{}, domain.ErrBadRequest
	}
}

func (r *LibraryRetrieval) searchPages(ctx context.Context, tenant domain.TenantID, unit Context, call llm.ToolCall) (ToolResult, error) {
	if unit.EquipmentModelID == nil {
		// A general library search is useful to a person, but cannot establish
		// applicability to an unidentified unit.
		if call.Name == "lookup_fault_code" {
			return toolResult("matches", []domain.FaultMatch{}, nil)
		}
		return toolResult("hits", []domain.PageHit{}, nil)
	}
	if r.search == nil {
		return ToolResult{}, domain.ErrDegraded
	}
	var input struct {
		Query string   `json:"query"`
		Code  string   `json:"code"`
		Kinds []string `json:"kinds"`
	}
	if json.Unmarshal(call.Input, &input) != nil {
		return ToolResult{}, domain.ErrValidation
	}
	request := library.SearchRequest{Query: input.Query, EquipmentModelID: unit.EquipmentModelID, Kinds: input.Kinds, Limit: 10}
	if call.Name == "lookup_fault_code" {
		request.Query = input.Code
		if !toolQuery(input.Code, 40) {
			return ToolResult{}, domain.ErrValidation
		}
	} else if !toolQuery(input.Query, 200) {
		return ToolResult{}, domain.ErrValidation
	}
	result, err := r.search.Search(ctx, tenant, request)
	if err != nil {
		return ToolResult{}, err
	}
	ids := []domain.PageID{}
	if call.Name == "lookup_fault_code" {
		matches := []domain.FaultMatch{}
		for _, fault := range result.FaultCodes {
			if strings.EqualFold(fault.Code, input.Code) {
				matches = append(matches, fault)
				if !slices.Contains(ids, fault.PageID) {
					ids = append(ids, fault.PageID)
				}
			}
		}
		pages, err := r.repo.BrainPages(ctx, tenant, unit.EquipmentModelID, ids)
		if err != nil {
			return ToolResult{}, err
		}
		sources := pageSources(pages)
		matches = slices.DeleteFunc(matches, func(match domain.FaultMatch) bool {
			_, linked := sources[domain.SourceRef{Source: domain.SourcePage, ID: match.PageID.String()}]
			return !linked
		})
		return toolResult("matches", matches, sources)
	}
	for _, hit := range result.Hits {
		ids = append(ids, hit.PageID)
	}
	pages, err := r.repo.BrainPages(ctx, tenant, unit.EquipmentModelID, ids)
	if err != nil {
		return ToolResult{}, err
	}
	sources := pageSources(pages)
	hits := slices.DeleteFunc(result.Hits, func(hit domain.PageHit) bool {
		_, linked := sources[domain.SourceRef{Source: domain.SourcePage, ID: hit.PageID.String()}]
		return !linked
	})
	return toolResult("hits", hits, sources)
}

func toolResult(key string, data any, sources map[domain.SourceRef]domain.SourceMeta) (ToolResult, error) {
	wire, err := json.Marshal(map[string]any{key: data})
	return ToolResult{Text: string(wire), Sources: sources}, err
}

func toolQuery(query string, limit int) bool {
	return strings.TrimSpace(query) != "" && utf8.RuneCountInString(query) <= limit
}
func pageSources(pages []store.BrainPage) map[domain.SourceRef]domain.SourceMeta {
	sources := map[domain.SourceRef]domain.SourceMeta{}
	for _, page := range pages {
		ref, meta := page.Source()
		sources[ref] = meta
	}
	return sources
}

// Known resolves prior-turn citation references through tenant RLS.
func (r *LibraryRetrieval) Known(ctx context.Context, tenant domain.TenantID, unit Context, refs []domain.SourceRef) (map[domain.SourceRef]domain.SourceMeta, error) {
	var pages []domain.PageID
	var fixes []domain.FixRecordID
	for _, ref := range refs {
		switch ref.Source {
		case domain.SourcePage:
			id, err := domain.ParsePageID(ref.ID)
			if err == nil {
				pages = append(pages, id)
			}
		case domain.SourceFixRecord:
			id, err := domain.ParseFixRecordID(ref.ID)
			if err == nil {
				fixes = append(fixes, id)
			}
		}
	}
	resolved, err := r.repo.BrainPages(ctx, tenant, unit.EquipmentModelID, pages)
	if err != nil {
		return nil, err
	}
	sources := pageSources(resolved)
	found, err := r.repo.BrainFixByIDsForUnit(ctx, tenant, unit.EquipmentModelID, unit.AssetID, fixes)
	if err != nil {
		return nil, err
	}
	for _, fix := range found {
		ref, meta := fix.Source()
		sources[ref] = meta
	}
	return sources, nil
}
