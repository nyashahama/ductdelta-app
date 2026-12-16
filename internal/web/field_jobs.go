package web

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type jobPageData struct {
	Items      []domain.JobRecord `json:"items"`
	NextCursor *string            `json:"next_cursor"`
	Query      string             `json:"-"`
}

func (h fieldHandlers) jobPage(r *http.Request, filter domain.JobFilter) (jobPageData, error) {
	limit, err := fieldPageLimit(r)
	if err != nil {
		return jobPageData{}, err
	}
	if cursor := r.URL.Query().Get("cursor"); cursor != "" {
		if err := readFieldCursor(cursor, &filter.Before); err != nil {
			return jobPageData{}, err
		}
		before := filter.Before
		if before.ID.IsZero() || before.At.IsZero() || before.View != filter.View || before.Priority < 0 || before.Priority > 2 {
			return jobPageData{}, domain.ErrBadRequest
		}
	}
	filter.Limit = limit + 1
	items, err := h.service.Jobs(r.Context(), fieldActor(r), filter)
	if err != nil {
		return jobPageData{}, err
	}
	page := jobPageData{Items: items, Query: filter.Query}
	if len(items) > limit {
		last := items[limit-1]
		page.Items = items[:limit]
		page.NextCursor = makeFieldCursor(last.Cursor(filter.View))
	}
	return page, nil
}

func (h fieldHandlers) listJobs(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	filter := domain.JobFilter{
		Status: domain.JobStatus(query.Get("status")),
		Query:  query.Get("q"),
		View:   domain.JobView(query.Get("view")),
	}
	switch query.Get("include") {
	case "":
	case "details":
		filter.Details = true
	default:
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	switch query.Get("assigned") {
	case "", "anyone":
	case "me":
		filter.Mine = true
	default:
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	if raw := query.Get("asset_id"); raw != "" {
		id, err := domain.ParseAssetID(raw)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		filter.Asset = id
	}
	page, err := h.jobPage(r, filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, page)
}

func (h fieldHandlers) getJob(w http.ResponseWriter, r *http.Request) {
	job, err := h.jobDetailByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, job)
}

func (h fieldHandlers) jobByPath(r *http.Request) (domain.JobRecord, error) {
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		return domain.JobRecord{}, err
	}
	return h.service.Job(r.Context(), fieldActor(r), id)
}

func (h fieldHandlers) createJob(w http.ResponseWriter, r *http.Request) {
	var input domain.JobInput
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	job, created, err := h.service.CreateJob(r.Context(), fieldActor(r), input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	identityJSON(w, status, job)
}

func (h fieldHandlers) jobsPage(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	filter := domain.JobFilter{Mine: true}
	switch status {
	case "", "open":
		status, filter.Active = "open", true
	case "closed", "cancelled":
		filter.Status = domain.JobStatus(status)
	default:
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	page, err := h.jobPage(r, filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if r.Header.Get("HX-Request") == "true" {
		renderIdentityHTML(w, r, http.StatusOK, fieldJobList(page, status, "/app/jobs"))
		return
	}
	newID, err := uuid.NewV7()
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	csrf := h.creds.CSRF(actor.SessionID.String())
	canManage := auth.Require(actor, auth.ViewTenantJobs, auth.Resource{TenantID: actor.TenantID}) == nil
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("My jobs", csrf, canManage, jobWorkspace(page, status, newID.String(), csrf)))
}

func (h fieldHandlers) createJobPage(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseJobID(r.PostForm.Get("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input := domain.JobInput{ID: id}
	if fault := strings.TrimSpace(r.PostForm.Get("reported_fault")); fault != "" {
		input.ReportedFault = &fault
	}
	job, _, err := h.service.CreateJob(r.Context(), fieldActor(r), input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/app/jobs/"+job.ID.String())
}

func (h fieldHandlers) jobDetailPage(w http.ResponseWriter, r *http.Request) {
	job, err := h.jobDetailByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	csrf := h.creds.CSRF(actor.SessionID.String())
	canManage := auth.Require(actor, auth.ViewTenantJobs, auth.Resource{TenantID: actor.TenantID}) == nil
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Job", csrf, canManage, fieldJobDetails(job, csrf, false, h.features.Diagnosis != nil)))
}

func fieldJobTitle(job domain.JobRecord) string {
	if job.ReportedFault != nil && strings.TrimSpace(*job.ReportedFault) != "" {
		return *job.ReportedFault
	}
	return "Job without a reported fault"
}

func jobStatusText(status domain.JobStatus) string {
	switch status {
	case domain.JobOpen:
		return "Open"
	case domain.JobInProgress:
		return "In progress"
	case domain.JobClosed:
		return "Closed"
	case domain.JobCancelled:
		return "Cancelled"
	}
	return string(status)
}

func jobPageURL(path, status, query, cursor string) string {
	params := url.Values{"status": {status}}
	if query != "" {
		params.Set("q", query)
	}
	if cursor != "" {
		params.Set("cursor", cursor)
	}
	return path + "?" + params.Encode()
}

func (h fieldHandlers) jobDetailByPath(r *http.Request) (domain.JobDetail, error) {
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		return domain.JobDetail{}, err
	}
	return h.service.JobDetail(r.Context(), fieldActor(r), id)
}
