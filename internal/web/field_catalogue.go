package web

import (
	"errors"
	"net/http"
	"regexp"
	"strings"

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
	h.renderModels(w, r, http.StatusOK, modelForm{})
}

type modelForm struct {
	Manufacturer, Family, Kind, Prefix, Example, Problem string
	Matches                                              []domain.EquipmentModel
	Checked                                              bool
}

func (h fieldHandlers) renderModels(w http.ResponseWriter, r *http.Request, status int, form modelForm) {
	query := r.URL.Query().Get("q")
	models, err := h.service.EquipmentModels(r.Context(), fieldActor(r), query)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	renderIdentityHTML(w, r, status, fieldPage("Equipment models", csrf, true, fieldModels(models, query, csrf, form)))
}

func (h fieldHandlers) createModelPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseEquipmentModelID(r.PostForm.Get("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	form := modelForm{Manufacturer: strings.TrimSpace(r.PostForm.Get("manufacturer")), Family: strings.TrimSpace(r.PostForm.Get("family")), Kind: r.PostForm.Get("kind"),
		Prefix: strings.ToUpper(strings.TrimSpace(r.PostForm.Get("model_prefix"))), Example: strings.TrimSpace(r.PostForm.Get("example"))}
	if form.Prefix == "" || !strings.HasPrefix(strings.ToUpper(form.Example), form.Prefix) {
		form.Problem = "The example does not start with this prefix. Check the nameplate and try again."
		h.renderModels(w, r, http.StatusUnprocessableEntity, form)
		return
	}
	if r.PostForm.Get("preview") == "yes" {
		form.Matches, err = h.service.MatchingFamilies(r.Context(), fieldActor(r), form.Manufacturer, form.Example)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		form.Checked = true
		h.renderModels(w, r, http.StatusOK, form)
		return
	}
	model, _, err := h.service.CreateEquipmentModel(r.Context(), fieldActor(r), domain.EquipmentModelInput{
		EquipmentModel: domain.EquipmentModel{ID: id, Manufacturer: form.Manufacturer, Family: form.Family, Kind: form.Kind},
		ModelPattern:   "^" + regexp.QuoteMeta(form.Prefix),
	})
	if errors.Is(err, domain.ErrConflict) {
		form.Problem = "A family with that name already exists. Check its units before adding a different family."
		h.renderModels(w, r, http.StatusConflict, form)
		return
	}
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, manualUploadURL(model.ID))
}
