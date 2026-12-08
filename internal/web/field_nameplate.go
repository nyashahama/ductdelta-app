package web

import (
	"net/http"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) identifyNameplate(w http.ResponseWriter, r *http.Request) {
	var input struct {
		PhotoKey domain.UploadKey `json:"photo_key"`
		SiteID   *domain.SiteID   `json:"site_id"`
	}
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	result, err := h.features.Assistant.Identify(r.Context(), fieldActor(r), input.PhotoKey, input.SiteID)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, result)
}
