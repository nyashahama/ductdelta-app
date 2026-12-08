package web

import (
	"net/http"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerCatalogueRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/equipment-models", h.equipmentModels)
	mux.HandleFunc("POST /v1/equipment-models", h.createEquipmentModel)
	mux.HandleFunc("GET /admin/models", h.adminModelsPage)
	mux.HandleFunc("POST /admin/models", h.createModelPage)
}

func (h fieldHandlers) equipmentModels(w http.ResponseWriter, r *http.Request) {
	models, err := h.service.EquipmentModels(r.Context(), fieldActor(r), r.URL.Query().Get("q"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, struct {
		Items []domain.EquipmentModel `json:"items"`
	}{models})
}

func (h fieldHandlers) createEquipmentModel(w http.ResponseWriter, r *http.Request) {
	var input domain.EquipmentModelInput
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	model, created, err := h.service.CreateEquipmentModel(r.Context(), fieldActor(r), input)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, createFieldStatus(created), model)
}

func (h fieldHandlers) adminModelsPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	query := r.URL.Query().Get("q")
	models, err := h.service.EquipmentModels(r.Context(), fieldActor(r), query)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Equipment models", csrf, true, fieldModels(models, query, csrf)))
}

func (h fieldHandlers) createModelPage(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseEquipmentModelID(r.PostForm.Get("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	_, _, err = h.service.CreateEquipmentModel(r.Context(), fieldActor(r), domain.EquipmentModelInput{
		EquipmentModel: domain.EquipmentModel{
			ID: id, Manufacturer: r.PostForm.Get("manufacturer"), Family: r.PostForm.Get("family"), Kind: r.PostForm.Get("kind"),
		},
		ModelPattern: r.PostForm.Get("model_pattern"),
	})
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/admin/models")
}
