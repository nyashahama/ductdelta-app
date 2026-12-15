package web

import (
	"net/http"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerAssetRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/sites", h.listSites)
	mux.HandleFunc("POST /v1/sites", h.createSite)
	mux.HandleFunc("GET /v1/sites/{id}", h.getSite)
	mux.HandleFunc("PATCH /v1/sites/{id}", h.patchSite)
	mux.HandleFunc("GET /v1/assets", h.listAssets)
	mux.HandleFunc("POST /v1/assets", h.createAsset)
	mux.HandleFunc("POST /v1/assets/identify", h.identifyNameplate)
	mux.HandleFunc("GET /v1/assets/{id}", h.getAsset)
	mux.HandleFunc("GET /v1/assets/{id}/nameplate", h.nameplatePhoto)
	mux.HandleFunc("PATCH /v1/assets/{id}", h.patchAsset)
	mux.HandleFunc("GET /app/assets/{id}", h.assetPage)
	mux.HandleFunc("GET /app/jobs/{id}/identify", h.linkAssetPage)
	mux.HandleFunc("POST /app/jobs/{id}/identify/site", h.createJobSitePage)
	mux.HandleFunc("POST /app/jobs/{id}/asset", h.confirmAssetPage)
	mux.HandleFunc("GET /admin/assets", h.adminAssetsPage)
	mux.HandleFunc("GET /admin/assets/{id}", h.adminAssetPage)
	mux.HandleFunc("POST /admin/assets/{id}", h.updateAdminAsset)
	mux.HandleFunc("GET /admin/sites", h.adminSitesPage)
	mux.HandleFunc("POST /admin/sites/{id}", h.patchSitePage)
}

type fieldItems[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

func fieldPagedItems[T any](items []T, limit int, getID func(T) any) fieldItems[T] {
	page := fieldItems[T]{Items: items}
	if len(items) > limit {
		page.Items = items[:limit]
		page.NextCursor = makeFieldCursor(getID(items[limit-1]))
	}
	return page
}

func (h fieldHandlers) listSites(w http.ResponseWriter, r *http.Request) {
	limit, err := fieldPageLimit(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	filter := domain.SiteFilter{Query: r.URL.Query().Get("q"), Limit: limit + 1}
	if err := readFieldCursor(r.URL.Query().Get("cursor"), &filter.Before); err != nil {
		WriteProblem(w, r, err)
		return
	}
	items, err := h.service.Sites(r.Context(), fieldActor(r), filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, fieldPagedItems(items, limit, func(site domain.SiteRecord) any { return site.ID }))
}

func (h fieldHandlers) createSite(w http.ResponseWriter, r *http.Request) {
	var input domain.SiteInput
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	site, created, err := h.service.CreateSite(r.Context(), fieldActor(r), input)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, createFieldStatus(created), site)
}

func (h fieldHandlers) getSite(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseSiteID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	site, err := h.service.Site(r.Context(), fieldActor(r), id)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, site)
}

func (h fieldHandlers) patchSite(w http.ResponseWriter, r *http.Request) {
	var input domain.SiteUpdate
	id, err := domain.ParseSiteID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	input.ID = id
	input.Version, input.Key, err = fieldPreconditions(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	site, err := h.service.UpdateSite(r.Context(), fieldActor(r), input)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, site)
}

func (h fieldHandlers) listAssets(w http.ResponseWriter, r *http.Request) {
	limit, err := fieldPageLimit(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	query := r.URL.Query()
	filter := domain.AssetFilter{Query: query.Get("q"), Limit: limit + 1}
	if query.Has("manufacturer") || query.Has("serial") {
		filter.Manufacturer, filter.Serial = query.Get("manufacturer"), query.Get("serial")
		if filter.Manufacturer == "" || filter.Serial == "" {
			WriteProblem(w, r, domain.ErrBadRequest)
			return
		}
	}
	if err := readFieldCursor(query.Get("cursor"), &filter.Before); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if ref := query.Get("site_id"); ref != "" {
		filter.Site, err = domain.ParseSiteID(ref)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
	}
	items, err := h.service.Assets(r.Context(), fieldActor(r), filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, fieldPagedItems(items, limit, func(asset domain.AssetRecord) any { return asset.ID }))
}

func (h fieldHandlers) createAsset(w http.ResponseWriter, r *http.Request) {
	var input domain.AssetInput
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	asset, created, err := h.service.CreateAsset(r.Context(), fieldActor(r), input)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, createFieldStatus(created), asset)
}

func (h fieldHandlers) getAsset(w http.ResponseWriter, r *http.Request) {
	asset, err := h.assetByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, asset)
}

func (h fieldHandlers) nameplatePhoto(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseAssetID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	image, contentType, err := h.service.Nameplate(r.Context(), fieldActor(r), id)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	writePrivatePhoto(w, image, contentType)
}

func writePrivatePhoto(w http.ResponseWriter, image []byte, contentType string) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", contentType)
	_, _ = w.Write(image)
}

func (h fieldHandlers) assetByPath(r *http.Request) (domain.AssetDetail, error) {
	id, err := domain.ParseAssetID(r.PathValue("id"))
	if err != nil {
		return domain.AssetDetail{}, err
	}
	return h.service.Asset(r.Context(), fieldActor(r), id)
}

func (h fieldHandlers) patchAsset(w http.ResponseWriter, r *http.Request) {
	var input domain.AssetUpdate
	id, err := domain.ParseAssetID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	input.ID = id
	input.Version, input.Key, err = fieldPreconditions(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	asset, err := h.service.UpdateAsset(r.Context(), fieldActor(r), input)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, asset)
}

func fieldPreconditions(r *http.Request) (int, domain.IdempotencyKey, error) {
	version, err := fieldVersion(r.Header.Get("If-Match"))
	if err != nil {
		return 0, domain.IdempotencyKey{}, err
	}
	key, err := fieldKey(r.Header.Get("Idempotency-Key"))
	return version, key, err
}

func createFieldStatus(created bool) int {
	if created {
		return http.StatusCreated
	}
	return http.StatusOK
}
