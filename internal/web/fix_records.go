package web

import (
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerFixRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/jobs/{id}/close", h.closeFixViaJob)
	mux.HandleFunc("POST /v1/sessions/{id}/close", h.closeFixViaSession)
	mux.HandleFunc("GET /v1/fix-records", h.listFixes)
	mux.HandleFunc("GET /v1/fix-records/{id}", h.getFix)
	mux.HandleFunc("PATCH /v1/fix-records/{id}", h.editFix)
	mux.HandleFunc("POST /v1/fix-records/{id}/review", h.reviewFix)
	mux.HandleFunc("GET /app/jobs/{id}/close", h.closeJobPage)
	mux.HandleFunc("POST /app/jobs/{id}/close", h.submitJobClose)
	mux.HandleFunc("GET /app/fix-records/{id}", h.fixPage)
	mux.HandleFunc("POST /app/fix-records/{id}", h.editFixPage)
	mux.HandleFunc("GET /admin/fixes", h.adminFixesPage)
	mux.HandleFunc("GET /admin/fixes/{id}", h.adminFixPage)
	mux.HandleFunc("POST /admin/fixes/{id}", h.editFixPage)
	mux.HandleFunc("POST /admin/fixes/{id}/review", h.reviewFixPage)
}

func (h fieldHandlers) closeFixViaJob(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.closeFixAPI(w, r, domain.FixClose{JobID: id})
}

func (h fieldHandlers) closeFixViaSession(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.closeFixAPI(w, r, domain.FixClose{SessionID: id})
}

func (h fieldHandlers) closeFixAPI(w http.ResponseWriter, r *http.Request, input domain.FixClose) {
	key, err := fieldKey(r.Header.Get("Idempotency-Key"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	var body struct {
		Fix              domain.FixInput `json:"fix_record"`
		ExpectedAssetID  *domain.AssetID `json:"expected_asset_id"`
		ExpectedFixCount *int            `json:"expected_fix_count"`
	}
	if err := decodeIdentityBody(r, &body); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if body.ExpectedAssetID != nil && (body.ExpectedAssetID.IsZero() || !input.SessionID.IsZero()) {
		WriteProblem(w, r, domain.ErrValidation)
		return
	}
	if body.ExpectedFixCount != nil && (*body.ExpectedFixCount < 0 || !input.SessionID.IsZero()) {
		WriteProblem(w, r, domain.ErrValidation)
		return
	}
	input.Key, input.Fix = key, body.Fix
	input.ExpectedAssetID, input.ExpectedFixCount = body.ExpectedAssetID, body.ExpectedFixCount
	fix, status, err := h.service.CloseFix(r.Context(), fieldActor(r), input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, status, fix)
}

func (h fieldHandlers) listFixes(w http.ResponseWriter, r *http.Request) {
	page, err := h.fixList(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, page)
}

func (h fieldHandlers) fixList(r *http.Request) (fieldItems[domain.ConfirmedFix], error) {
	limit, err := fieldPageLimit(r)
	if err != nil {
		return fieldItems[domain.ConfirmedFix]{}, err
	}
	query := r.URL.Query()
	filter := domain.FixFilter{Outcome: domain.Outcome(query.Get("outcome")), Limit: limit + 1}
	if value := query.Get("reviewed"); value != "" {
		reviewed, err := strconv.ParseBool(value)
		if err != nil {
			return fieldItems[domain.ConfirmedFix]{}, domain.ErrBadRequest
		}
		filter.Reviewed = &reviewed
	}
	if err := readFieldCursor(query.Get("cursor"), &filter.Cursor); err != nil {
		return fieldItems[domain.ConfirmedFix]{}, err
	}
	items, err := h.service.Fixes(r.Context(), fieldActor(r), filter)
	return fieldPagedItems(items, limit, func(fix domain.ConfirmedFix) any { return fix.ID }), err
}

func (h fieldHandlers) getFix(w http.ResponseWriter, r *http.Request) {
	fix, err := h.fixByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, fix)
}

func (h fieldHandlers) fixByPath(r *http.Request) (domain.ConfirmedFix, error) {
	id, err := domain.ParseFixRecordID(r.PathValue("id"))
	if err != nil {
		return domain.ConfirmedFix{}, err
	}
	return h.service.Fix(r.Context(), fieldActor(r), id)
}

func (h fieldHandlers) editFix(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseFixRecordID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	version, key, err := fieldPreconditions(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input := domain.FixEdit{ID: id, Version: version, Key: key}
	if err := decodeIdentityBody(r, &input.Patch); err != nil {
		WriteProblem(w, r, err)
		return
	}
	fix, err := h.service.EditFix(r.Context(), fieldActor(r), input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, fix)
}

func (h fieldHandlers) reviewFix(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseFixRecordID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	version, key, err := fieldPreconditions(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	var body struct {
		Override domain.Outcome `json:"outcome_override"`
		Note     string         `json:"note"`
		TeamNote *string        `json:"team_note"`
		Minutes  *int           `json:"minutes"`
	}
	if err := decodeIdentityBody(r, &body); err != nil {
		WriteProblem(w, r, err)
		return
	}
	fix, err := h.service.ReviewFix(r.Context(), fieldActor(r), domain.FixReview{
		ID: id, Version: version, Key: key, OutcomeOverride: body.Override, Note: body.Note, TeamNote: body.TeamNote, Minutes: body.Minutes,
	}, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, fix)
}
