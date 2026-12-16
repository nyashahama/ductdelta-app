package web

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func fieldKey(value string) (domain.IdempotencyKey, error) {
	if value == "" {
		return domain.IdempotencyKey{}, nil
	}
	id, err := domain.ParseIdempotencyKey(value)
	if err != nil || uuid.UUID(id).Version() != 7 {
		return domain.IdempotencyKey{}, domain.ErrBadRequest
	}
	return id, nil
}

func fieldVersion(header string) (int, error) {
	if len(header) < 3 || header[0] != '"' || header[len(header)-1] != '"' {
		return 0, domain.ErrBadRequest
	}
	n, err := strconv.Atoi(header[1 : len(header)-1])
	if err != nil || n < 1 || strings.IndexFunc(header[1:len(header)-1], func(r rune) bool { return r < '0' || r > '9' }) != -1 {
		return 0, domain.ErrBadRequest
	}
	return n, nil
}

func jobAction(r *http.Request) (domain.JobAction, error) {
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		return domain.JobAction{}, err
	}
	version, err := fieldVersion(r.Header.Get("If-Match"))
	if err != nil {
		return domain.JobAction{}, err
	}
	key, err := fieldKey(r.Header.Get("Idempotency-Key"))
	return domain.JobAction{ID: id, Version: version, Key: key}, err
}

func jobFormAction(r *http.Request) (domain.JobAction, error) {
	if err := r.ParseForm(); err != nil {
		return domain.JobAction{}, identityBodyError(err)
	}
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		return domain.JobAction{}, err
	}
	version, err := strconv.Atoi(r.PostForm.Get("version"))
	if err != nil || version < 1 {
		return domain.JobAction{}, domain.ErrBadRequest
	}
	key, err := fieldKey(r.PostForm.Get("idempotency_key"))
	return domain.JobAction{ID: id, Version: version, Key: key}, err
}

func (h fieldHandlers) patchJob(w http.ResponseWriter, r *http.Request) {
	input, err := jobAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	var patch struct {
		Asset *domain.AssetID `json:"asset_id"`
		Fault *string         `json:"reported_fault"`
		Owner *domain.UserID  `json:"assigned_to"`
	}
	if err := decodeIdentityBody(r, &patch); err != nil {
		WriteProblem(w, r, err)
		return
	}
	job, err := h.service.UpdateJob(r.Context(), fieldActor(r), domain.JobUpdate{
		JobAction: input, AssetID: patch.Asset, ReportedFault: patch.Fault, AssignedTo: patch.Owner,
	})
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, job)
}

func (h fieldHandlers) cancelJob(w http.ResponseWriter, r *http.Request) {
	input, err := jobAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	job, err := h.service.CancelJob(r.Context(), fieldActor(r), input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, job)
}

func (h fieldHandlers) reopenJob(w http.ResponseWriter, r *http.Request) {
	input, err := jobAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	var body struct {
		Reason string            `json:"reason"`
		Kind   domain.ReopenKind `json:"reopen_kind"`
	}
	if err := decodeIdentityBody(r, &body); err != nil {
		WriteProblem(w, r, err)
		return
	}
	input.ReopenKind = body.Kind
	job, err := h.service.ReopenJob(r.Context(), fieldActor(r), input, body.Reason, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, job)
}

func (h fieldHandlers) cancelJobPage(w http.ResponseWriter, r *http.Request) {
	input, err := jobFormAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if _, err := h.service.CancelJob(r.Context(), fieldActor(r), input, requestID(r.Context())); err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/app/jobs?status=cancelled")
}

func requireBackOffice(r *http.Request) error {
	actor := fieldActor(r)
	return auth.Require(actor, auth.ViewTenantJobs, auth.Resource{TenantID: actor.TenantID})
}

func (h fieldHandlers) adminJobsPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	status := r.URL.Query().Get("status")
	filter := domain.JobFilter{Status: domain.JobStatus(status), Query: strings.TrimSpace(r.URL.Query().Get("q")), Details: true}
	if status == "" || status == "open" {
		status, filter.Status, filter.Active = "open", "", true
	}
	page, err := h.jobPage(r, filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	content := fieldJobList(page, status, "/admin/jobs")
	if r.Header.Get("HX-Request") != "true" {
		csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
		content = fieldPage("Team jobs", csrf, true, content)
	}
	renderIdentityHTML(w, r, http.StatusOK, content)
}

func (h fieldHandlers) adminJobPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	job, err := h.jobDetailByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Job", csrf, true, fieldJobDetails(job, csrf, true, h.features.Diagnosis != nil)))
}

func (h fieldHandlers) reopenJobPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	input, err := jobFormAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input.SameFault = r.PostForm.Get("same_fault") == "yes"
	input.ReopenKind = domain.ReopenKind(r.PostForm.Get("reopen_kind"))
	if input.ReopenKind == "" && !input.SameFault {
		WriteProblem(w, r, &domain.ValidationError{Fields: []domain.FieldError{{Field: "reopen_kind", Message: "Choose what happened before reopening this job."}}})
		return
	}
	if _, err := h.service.ReopenJob(r.Context(), fieldActor(r), input, r.PostForm.Get("reason"), requestID(r.Context())); err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/admin/jobs/"+input.ID.String())
}

func newFieldKey() string {
	id, err := uuid.NewV7()
	if err != nil {
		return ""
	}
	return id.String()
}
