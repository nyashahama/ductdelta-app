package web

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type reviewForm struct {
	Decision, Note, TeamNote, Minutes, Problem string
	History                                    []domain.ReviewEntry
}

func (h fieldHandlers) reviewFixPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseFixRecordID(r.PathValue("id"))
	version, versionErr := strconv.Atoi(r.PostForm.Get("version"))
	key, keyErr := fieldKey(r.PostForm.Get("idempotency_key"))
	if err != nil || versionErr != nil || keyErr != nil || version < 1 {
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	form := reviewForm{
		Decision: r.PostForm.Get("outcome_override"), Note: r.PostForm.Get("note"),
		TeamNote: r.PostForm.Get("team_note"), Minutes: r.PostForm.Get("minutes"),
	}
	input := domain.FixReview{ID: id, Version: version, Key: key, OutcomeOverride: domain.Outcome(form.Decision), Note: form.Note}
	if r.PostForm.Has("team_note") {
		input.TeamNote = &form.TeamNote
	}
	if form.Minutes != "" {
		n, parseErr := strconv.Atoi(form.Minutes)
		if parseErr != nil {
			form.Problem = "Enter whole minutes or leave the time blank."
		}
		input.Minutes = &n
	}
	actor := fieldActor(r)
	status := http.StatusUnprocessableEntity
	if form.Problem == "" {
		_, err = h.service.ReviewFix(r.Context(), actor, input, requestID(r.Context()))
		switch {
		case err == nil:
			webIdentityRedirect(w, r, "/admin/fixes/"+id.String()+"#review")
			return
		case errors.Is(err, domain.ErrVersionMismatch), errors.Is(err, domain.ErrValidation):
			if validation, ok := errors.AsType[*domain.ValidationError](err); ok && len(validation.Fields) > 0 {
				form.Problem = validation.Fields[0].Message
			}
		default:
			WriteProblem(w, r, err)
			return
		}
	}
	fix, err := h.service.Fix(r.Context(), actor, id)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if fix.Version != version {
		status = http.StatusPreconditionFailed
		form.Problem = "The repair changed. Your review was not saved. Compare the current report and history with your draft before saving again."
	}
	h.renderFixPage(w, r, fix, &form, status)
}
