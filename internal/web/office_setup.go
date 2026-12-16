package web

import (
	"net/http"
	"slices"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) officeSetup(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	var before domain.AssetID
	query := r.URL.Query()
	if raw := query.Get("before"); raw != "" {
		id, err := domain.ParseAssetID(raw)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		before = id
	}
	missing := query.Get("missing") == "1"
	actor := fieldActor(r)
	setup, err := h.service.OfficeSetup(r.Context(), actor, before, missing)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	next := ""
	if !setup.Next.IsZero() {
		query.Set("before", setup.Next.String())
		next = "/admin/setup?" + query.Encode() + "#coverage"
	}
	csrf := h.creds.CSRF(actor.SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Company setup", csrf, true, officeChecklist(setup, missing, next, csrf)))
}

func (h fieldHandlers) linkSetupUnit(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseAssetID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	family, err := domain.ParseEquipmentModelID(r.PostForm.Get("equipment_model_id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	version, err := strconv.Atoi(r.PostForm.Get("version"))
	key, keyErr := fieldKey(r.PostForm.Get("idempotency_key"))
	if err != nil || version < 1 || keyErr != nil || key.IsZero() {
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	actor := fieldActor(r)
	unit, err := h.service.Asset(r.Context(), actor, id)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	matches, err := h.service.MatchingFamilies(r.Context(), actor, unit.ManufacturerText, unit.ModelText)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if !slices.ContainsFunc(matches, func(m domain.EquipmentModel) bool { return m.ID == family }) {
		WriteProblem(w, r, domain.ErrConflict)
		return
	}
	_, err = h.service.UpdateAsset(r.Context(), actor, domain.AssetUpdate{ID: id, Key: key, Version: version, EquipmentModelID: domain.FieldChange[domain.EquipmentModelID]{Present: true, Value: &family}})
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/admin/setup#coverage")
}

func currentCoverage(current bool) string {
	if current {
		return "page"
	}
	return "false"
}
