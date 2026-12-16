package web

import (
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerFollowUps(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/jobs/{id}/follow-up", h.getFollowUp)
	mux.HandleFunc("POST /v1/jobs/{id}/follow-up", h.saveFollowUp)
	mux.HandleFunc("GET /admin/follow-ups", h.followUpList)
	mux.HandleFunc("GET /admin/follow-ups/{id}", h.followUpPage)
	mux.HandleFunc("POST /admin/follow-ups/{id}", h.postFollowUp)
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

func (h fieldHandlers) followUpPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	state, err := h.readFollowUp(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input := domain.FollowUpInput{}
	if state.Pending != nil {
		input = state.Pending.FollowUpInput
	} else if state.Job.AssignedTo != nil {
		input.OwnerID = *state.Job.AssignedTo
	}
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Visit follow-up", csrf, true, followUpForm(state, input, csrf)))
}

func (h fieldHandlers) postFollowUp(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	action, err := jobFormAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	owner, err := domain.ParseUserID(r.PostForm.Get("owner_id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input := domain.FollowUpInput{Result: r.PostForm.Get("result"), Summary: r.PostForm.Get("summary"), NextAction: r.PostForm.Get("next_action"), OwnerID: owner, UpdateBy: r.PostForm.Get("update_by")}
	if _, err = h.service.SaveFollowUp(r.Context(), fieldActor(r), action, input, requestID(r.Context())); err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/admin/follow-ups/"+action.ID.String())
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
