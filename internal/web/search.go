package web

import (
	"net/http"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func Principal(r *http.Request) (auth.Principal, error) {
	s, ok := AuthenticatedSession(r.Context())
	if !ok {
		return auth.Principal{}, domain.ErrUnauthenticated
	}
	return s.Principal, nil
}

func RegisterSearch(mux *http.ServeMux, service *app.ManualSearch, identify func(*http.Request) (auth.Principal, error)) {
	search := func(w http.ResponseWriter, r *http.Request) {
		p, err := identify(r)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		params := r.URL.Query()
		req := domain.SearchRequest{Query: params.Get("q"), Kinds: params["kind"]}
		if raw := params.Get("equipment_model_id"); raw != "" {
			id, err := domain.ParseEquipmentModelID(raw)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			req.EquipmentModelID = &id
		}
		html := r.URL.Path == "/app/library"
		var result domain.SearchResult
		if !html || req.Query != "" {
			result, err = service.Search(r.Context(), p, req)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
		}
		if !html {
			identityJSON(w, 200, result)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		content := searchResults(req.Query, result)
		if r.Header.Get("HX-Request") != "true" {
			content = fieldPage("Manual library", "", p.Role != auth.Tech, searchForm(req.Query, result))
		}
		_ = content.Render(r.Context(), w)
	}
	mux.HandleFunc("GET /v1/library/search", search)
	mux.HandleFunc("GET /app/library", search)
	mux.HandleFunc("GET /v1/library/prefetch", func(w http.ResponseWriter, r *http.Request) {
		p, err := identify(r)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		var ids []domain.AssetID
		for _, raw := range strings.Split(r.URL.Query().Get("asset_ids"), ",") {
			id, err := domain.ParseAssetID(raw)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			ids = append(ids, id)
		}
		out, err := service.Prefetch(r.Context(), p, ids)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		identityJSON(w, 200, out)
	})
}
