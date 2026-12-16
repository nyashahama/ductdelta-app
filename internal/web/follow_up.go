package web

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerFollowUps(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/jobs/{id}/follow-up", h.getFollowUp)
	mux.HandleFunc("POST /v1/jobs/{id}/follow-up", h.saveFollowUp)
	mux.HandleFunc("GET /admin/follow-ups", h.followUpList)
	for _, method := range []string{"GET", "POST"} {
		mux.HandleFunc(method+" /admin/follow-ups/{id}", h.followUpPage(true))
		mux.HandleFunc(method+" /app/jobs/{id}/follow-up", h.followUpPage(false))
	}
}

func (h fieldHandlers) readFollowUp(r *http.Request) (domain.FollowUpState, error) {
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		return domain.FollowUpState{}, err
	}
	return h.service.FollowUp(r.Context(), fieldActor(r), id)
}

func (h fieldHandlers) getFollowUp(w http.ResponseWriter, r *http.Request) {
	state, err := h.readFollowUp(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, state)
}

func (h fieldHandlers) saveFollowUp(w http.ResponseWriter, r *http.Request) {
	action, err := jobAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	var input domain.FollowUpInput
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	job, err := h.service.SaveFollowUp(r.Context(), fieldActor(r), action, input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, job)
}

func (h fieldHandlers) followUpList(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	offset := 0
	if s := r.URL.Query().Get("offset"); s != "" {
		n, err := strconv.ParseUint(s, 10, 31)
		if err != nil {
			WriteProblem(w, r, domain.ErrBadRequest)
			return
		}
		offset = int(n)
	}
	items, err := h.service.PendingFollowUps(r.Context(), fieldActor(r), offset)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Follow-ups", csrf, true, followUpList(items, offset)))
}

func fieldPlanPath(id domain.JobID) string { return "/app/jobs/" + id.String() + "/follow-up" }

type planForm struct {
	Office                bool
	CSRF, Problem, JobURL string
	Input                 domain.FollowUpInput
}

func (h fieldHandlers) followUpPage(office bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if office {
			if err := requireBackOffice(r); err != nil {
				WriteProblem(w, r, err)
				return
			}
		}
		form := planForm{Office: office, CSRF: h.creds.CSRF(fieldActor(r).SessionID.String())}
		status := http.StatusOK
		if r.Method == http.MethodPost {
			err := h.postFollowUp(r, &form.Input)
			switch {
			case err == nil:
				webIdentityRedirect(w, r, r.URL.Path)
				return
			case errors.Is(err, domain.ErrVersionMismatch):
				status, form.Problem = http.StatusPreconditionFailed, "The job changed. Check the job and current plan before saving your entries again."
			case errors.Is(err, domain.ErrValidation):
				status, form.Problem = http.StatusUnprocessableEntity, "Check the result, owner, next action and update date."
				if validation, ok := errors.AsType[*domain.ValidationError](err); ok && len(validation.Fields) > 0 {
					form.Problem = validation.Fields[0].Message
				}
			default:
				WriteProblem(w, r, err)
				return
			}
		}
		// Check access again on a rejected post. The order could now belong to
		// another technician, and only the saved plan may be copied to a customer.
		state, err := h.readFollowUp(r)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		form.JobURL = "/app/jobs/" + state.Job.ID.String()
		if office {
			form.JobURL = "/admin/jobs/" + state.Job.ID.String()
		}
		if form.Problem == "" {
			if state.Pending != nil {
				form.Input = state.Pending.FollowUpInput
			} else if state.Job.AssignedTo != nil {
				form.Input.OwnerID = *state.Job.AssignedTo
			}
		}
		renderIdentityHTML(w, r, status, fieldPage("Visit follow-up", form.CSRF, isOfficeUser(r.Context()), followUpForm(state, form)))
	}
}

func (h fieldHandlers) postFollowUp(r *http.Request, input *domain.FollowUpInput) error {
	action, err := jobFormAction(r)
	if err != nil {
		return err
	}
	input.Result = r.PostForm.Get("result")
	input.Summary = r.PostForm.Get("summary")
	input.NextAction = r.PostForm.Get("next_action")
	input.UpdateBy = r.PostForm.Get("update_by")
	input.OwnerID, err = domain.ParseUserID(r.PostForm.Get("owner_id"))
	if err != nil {
		return domain.ErrValidation
	}
	_, err = h.service.SaveFollowUp(r.Context(), fieldActor(r), action, *input, requestID(r.Context()))
	return err
}

var followUpResults = []struct{ value, label string }{
	{"awaiting_part", "Waiting for a part"}, {"awaiting_approval", "Waiting for approval"}, {"temporary", "Temporary work"}, {"unable_to_verify", "Unable to verify"}, {"needs_lead", "Lead review needed"},
}

func followUpLabel(result string) string {
	for _, option := range followUpResults {
		if result == option.value {
			return option.label
		}
	}
	return "Follow-up needed"
}

func followUpEquipment(item domain.FollowUp) string {
	if item.Serial == "" {
		return item.Site
	}
	if item.Site == "" {
		return "S/N " + item.Serial
	}
	return item.Site + " · S/N " + item.Serial
}

func followUpIdentity(item domain.FollowUp) string {
	if item.Reference != "" {
		return item.Reference
	}
	if unit := followUpEquipment(item); unit != "" {
		return unit
	}
	return "Job " + item.JobID.String()
}
