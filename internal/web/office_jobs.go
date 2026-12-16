package web

import (
	"errors"
	"net/http"
	"slices"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerOfficeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /admin/setup", h.officeSetup)
	mux.HandleFunc("POST /admin/setup/manual-owner", h.officeSetup)
	mux.HandleFunc("POST /admin/setup/{id}/link", h.linkSetupUnit)
	for _, method := range []string{"GET", "POST"} {
		mux.HandleFunc(method+" /admin/jobs/new", h.officeJob)
		mux.HandleFunc(method+" /admin/jobs/{id}/assign", h.officeJob)
	}
}

type dispatchForm struct {
	CSRF, Query, ID, Reference, Fault, Problem string
	Job                                        *domain.JobDetail
	Techs                                      []domain.StaffChoice
	Assets                                     []domain.AssetRecord
}

func canChangeAssignment(job domain.JobDetail) bool {
	return job.Status == domain.JobOpen && job.Session == nil && len(job.EndedDiagnoses) == 0 && job.FixRecordID == nil
}

func (h fieldHandlers) officeJob(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	choices, err := h.service.Technicians(r.Context(), actor)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	form := dispatchForm{CSRF: h.creds.CSRF(actor.SessionID.String()), Techs: choices, Query: r.URL.Query().Get("q"), ID: newFieldKey()}
	title := "Create work order"
	if r.PathValue("id") != "" {
		title = "Change assignment"
		detail, err := h.jobDetailByPath(r)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		form.Job = &detail
	} else {
		form.Assets, err = h.service.Assets(r.Context(), actor, domain.AssetFilter{Query: form.Query, Limit: 100})
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
	}
	status := http.StatusOK
	if r.Method == http.MethodPost {
		if err := r.ParseForm(); err != nil {
			WriteProblem(w, r, identityBodyError(err))
			return
		}
		job, err := h.saveDispatch(r, &form)
		if err == nil {
			webIdentityRedirect(w, r, "/admin/jobs/"+job.ID.String())
			return
		}
		switch {
		case errors.Is(err, domain.ErrVersionMismatch):
			status, form.Problem = http.StatusPreconditionFailed, "The assignment changed. Review the current job before trying again."
		case errors.Is(err, domain.ErrConflict), errors.Is(err, domain.ErrIdempotencyMismatch):
			status, form.Problem = http.StatusConflict, "This work order already exists or the form was submitted with different details. Check company jobs before creating another."
		case errors.Is(err, domain.ErrInvalidTransition):
			status, form.Problem = http.StatusConflict, "Work has already started. The assignment cannot be changed."
		case errors.Is(err, domain.ErrNotFound), errors.Is(err, domain.ErrValidation):
			status, form.Problem = http.StatusUnprocessableEntity, "Check the reference and fault, then select an available unit and active technician."
		default:
			WriteProblem(w, r, err)
			return
		}
	}
	renderIdentityHTML(w, r, status, fieldPage(title, form.CSRF, true, officeJobForm(form)))
}

func (h fieldHandlers) saveDispatch(r *http.Request, form *dispatchForm) (domain.JobRecord, error) {
	actor := fieldActor(r)
	var empty domain.JobRecord
	form.Reference, form.Fault = r.PostForm.Get("external_ref"), r.PostForm.Get("reported_fault")
	tech, err := domain.ParseUserID(r.PostForm.Get("assigned_to"))
	if err != nil || !slices.ContainsFunc(form.Techs, func(t domain.StaffChoice) bool { return t.ID == tech }) {
		return empty, domain.ErrValidation
	}
	if form.Job != nil {
		action, err := jobFormAction(r)
		if err != nil {
			return empty, err
		}
		return h.service.UpdateJob(r.Context(), actor, domain.JobUpdate{JobAction: action, AssignedTo: &tech})
	}
	id, err := domain.ParseJobID(r.PostForm.Get("id"))
	if err != nil {
		return empty, err
	}
	asset, err := domain.ParseAssetID(r.PostForm.Get("asset_id"))
	ref, fault := formText(r, "external_ref"), formText(r, "reported_fault")
	if err != nil || ref == nil || fault == nil {
		return empty, domain.ErrValidation
	}
	job, _, err := h.service.CreateJob(r.Context(), actor, domain.JobInput{ID: id, AssetID: &asset, ReportedFault: fault, AssignedTo: &tech, ExternalRef: ref}, requestID(r.Context()))
	return job, err
}
