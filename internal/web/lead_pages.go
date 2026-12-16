package web

import (
	"errors"
	"net/http"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerHelpPages(mux *http.ServeMux) {
	mux.HandleFunc("GET /app/sessions/{id}/help", h.visitHelpPage)
	mux.HandleFunc("POST /app/sessions/{id}/help", h.visitHelpPage)
	mux.HandleFunc("POST /app/sessions/{id}/help/{request}/cancel", h.cancelHelpPage)
	mux.HandleFunc("GET /admin/help", h.inboxPage)
	mux.HandleFunc("GET /admin/help/{request}", h.questionPage)
	mux.HandleFunc("POST /admin/help/{request}/respond", h.questionPage)
}

func helpPath(id domain.SessionID) string { return "/app/sessions/" + id.String() + "/help" }

func inboxPath(id domain.LeadRequestID) string { return "/admin/help/" + id.String() }

func helpSubject(q domain.LeadRequest) string {
	fields := make([]string, 0, 4)
	for _, value := range []string{q.Reference, q.Site, q.Equipment, q.Serial} {
		if value != "" {
			fields = append(fields, value)
		}
	}
	if len(fields) == 0 {
		return "Job " + q.JobID.String()[24:]
	}
	return strings.Join(fields, " · ")
}

func helpMessage(err error) (int, string) {
	switch {
	case errors.Is(err, domain.ErrValidation):
		return http.StatusUnprocessableEntity, "Check the message and the selected person. No change was saved."
	case errors.Is(err, domain.ErrConflict), errors.Is(err, domain.ErrInvalidTransition), errors.Is(err, domain.ErrIdempotencyMismatch):
		return http.StatusConflict, "This request changed. Check the latest status before trying again."
	default:
		return 0, ""
	}
}

func (h fieldHandlers) visitHelpPage(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	status, message := http.StatusOK, ""
	var q domain.LeadQuestion
	if r.Method == http.MethodPost {
		if err := r.ParseForm(); err != nil {
			WriteProblem(w, r, identityBodyError(err))
			return
		}
		q.ID, err = domain.ParseLeadRequestID(r.PostForm.Get("request_id"))
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		q.RecipientID, _ = domain.ParseUserID(r.PostForm.Get("recipient_id"))
		q.Question = r.PostForm.Get("question")
		if _, _, err = h.features.Diagnosis.AskLead(r.Context(), actor, id, q, requestID(r.Context())); err == nil {
			webIdentityRedirect(w, r, helpPath(id))
			return
		}
		status, message = helpMessage(err)
		if status == 0 {
			WriteProblem(w, r, err)
			return
		}
	}
	state, err := h.features.Diagnosis.VisitHelp(r.Context(), actor, id)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(actor.SessionID.String())
	renderIdentityHTML(w, r, status, fieldPage("Lead help", csrf, requireBackOffice(r) == nil, visitHelp(id, state, q, csrf, message)))
}

func (h fieldHandlers) cancelHelpPage(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	key, err := domain.ParseLeadRequestID(r.PathValue("request"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if _, err = h.features.Diagnosis.CancelHelp(r.Context(), fieldActor(r), id, key, requestID(r.Context())); err != nil && !errors.Is(err, domain.ErrInvalidTransition) {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, helpPath(id))
}

func (h fieldHandlers) inboxPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	offset, err := helpOffset(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	items, err := h.features.Diagnosis.LeadInbox(r.Context(), actor, offset)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(actor.SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Lead inbox", csrf, true, leadInbox(items, offset)))
}

func (h fieldHandlers) questionPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	id, err := domain.ParseLeadRequestID(r.PathValue("request"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	status, message := http.StatusOK, ""
	var response domain.LeadResponse
	if r.Method == http.MethodPost {
		if err := r.ParseForm(); err != nil {
			WriteProblem(w, r, identityBodyError(err))
			return
		}
		response.Action = domain.HelpAction(r.PostForm.Get("action"))
		response.Reply = r.PostForm.Get("reply")
		if _, err = h.features.Diagnosis.RespondToHelp(r.Context(), actor, id, response, requestID(r.Context())); err == nil {
			webIdentityRedirect(w, r, inboxPath(id))
			return
		}
		status, message = helpMessage(err)
		if status == 0 {
			WriteProblem(w, r, err)
			return
		}
	}
	q, err := h.features.Diagnosis.AssignedHelp(r.Context(), actor, id)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	data, err := h.sessionData(r, q.SessionID)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	renderIdentityHTML(w, r, status, fieldPage("Visit question", data.CSRF, true, leadQuestion(q, data, response.Reply, message)))
}
