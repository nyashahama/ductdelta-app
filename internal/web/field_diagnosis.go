package web

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type fieldSessionData struct {
	ID         domain.SessionID
	JobID      domain.JobID
	CSRF       string
	Pending    bool
	State      domain.State
	Card       *storedStep
	Events     []domain.Event
	Message    string
	ReadOnly   bool
	LatestHelp *domain.LeadRequest
}

func (h fieldHandlers) registerDiagnosisPages(mux *http.ServeMux) {
	h.registerHelpPages(mux)
	mux.HandleFunc("POST /app/jobs/{id}/start", h.startDiagnosisPage)
	mux.HandleFunc("GET /app/sessions/{id}", h.diagnosisPage)
	mux.HandleFunc("POST /app/sessions/{id}/events", h.diagnosisEventPage)
	mux.HandleFunc("POST /app/sessions/{id}/conclusion", h.diagnosisConclusionPage)
	mux.HandleFunc("POST /app/sessions/{id}/abandon", h.abandonDiagnosisPage)
	mux.HandleFunc("GET /app/sessions/{id}/close", h.closeDiagnosisPage)
	mux.HandleFunc("POST /app/sessions/{id}/close", h.submitDiagnosisClose)
	mux.HandleFunc("GET /app/sessions/{id}/stream", h.diagnosisPageStream)
	mux.HandleFunc("GET /v1/sessions/{id}/fix-draft", h.fixDraft)
}

func (h fieldHandlers) startDiagnosisPage(w http.ResponseWriter, r *http.Request) {
	job, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseSessionID(r.PostForm.Get("session_id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	active, err := h.features.Diagnosis.StartFromField(r.Context(), fieldActor(r), id, job, r.PostForm.Get("symptom"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/app/sessions/"+active.String())
}

func (h fieldHandlers) sessionData(r *http.Request, id domain.SessionID) (fieldSessionData, error) {
	actor := fieldActor(r)
	stored, err := h.features.Diagnosis.Get(r.Context(), actor, id)
	if err != nil {
		return fieldSessionData{}, err
	}
	data := fieldSessionData{
		ID: id, JobID: stored.JobID, Pending: stored.Pending, State: stored.State, Events: stored.Events,
		CSRF: h.creds.CSRF(actor.SessionID.String()), ReadOnly: stored.ReadOnly,
	}
	if data.State.Awaiting != nil {
		for _, event := range data.Events {
			if event.Seq == data.State.Awaiting.CardSeq {
				card, err := storedStepFrom(event)
				if err != nil {
					return data, err
				}
				data.Card = &card
				break
			}
		}
	}
	return data, nil
}

func (h fieldHandlers) sessionByPath(r *http.Request) (fieldSessionData, error) {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return fieldSessionData{}, err
	}
	return h.sessionData(r, id)
}

func (h fieldHandlers) diagnosisPage(w http.ResponseWriter, r *http.Request) {
	data, err := h.sessionByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.renderDiagnosis(w, r, data, http.StatusOK)
}

func (h fieldHandlers) renderDiagnosis(w http.ResponseWriter, r *http.Request, data fieldSessionData, status int) {
	if !data.ReadOnly {
		if state, err := h.features.Diagnosis.VisitHelp(r.Context(), fieldActor(r), data.ID); err == nil && len(state.Requests) > 0 {
			data.LatestHelp = &state.Requests[0]
		}
	}
	component := fieldDiagnosisPage(data)
	if data.ReadOnly {
		component = fieldTranscript(data, false)
	}
	if r.Header.Get("HX-Request") != "true" {
		component = fieldPage("Diagnosis", data.CSRF, requireBackOffice(r) == nil, component)
	}
	renderIdentityHTML(w, r, status, component)
}

func (h fieldHandlers) diagnosisEventPage(w http.ResponseWriter, r *http.Request) {
	id, event, err := readDiagnosisPost(r, buildDiagnosisEvent)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.appendDiagnosisPage(w, r, id, event, "")
}

func readDiagnosisPost(r *http.Request, build func(*http.Request) (domain.EventKind, any, error)) (domain.SessionID, domain.Event, error) {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return id, domain.Event{}, err
	}
	if err := r.ParseForm(); err != nil {
		return id, domain.Event{}, identityBodyError(err)
	}
	eventID, err := domain.ParseEventID(r.PostForm.Get("event_id"))
	if err != nil {
		return id, domain.Event{}, err
	}
	kind, data, err := build(r)
	if err != nil {
		return id, domain.Event{}, err
	}
	payload, err := json.Marshal(data)
	return id, domain.Event{ID: eventID, Kind: kind, Payload: payload}, err
}

func buildDiagnosisEvent(r *http.Request) (domain.EventKind, any, error) {
	form := r.PostForm
	version := domain.PayloadVersion{V: 1}
	kind := domain.EventKind(form.Get("kind"))
	if kind == domain.EventNote {
		return kind, domain.NotePayload{PayloadVersion: version, Text: form.Get("note")}, nil
	}
	if kind == domain.EventResumed {
		return kind, version, nil
	}
	card, err := strconv.ParseInt(form.Get("for_card_seq"), 10, 64)
	if err != nil || card < 1 {
		return "", nil, domain.ErrBadRequest
	}
	switch kind {
	case domain.EventReading, domain.EventAnswer:
		data, err := fieldReadingOrAnswer(r, kind, card)
		return kind, data, err
	case domain.EventSkip:
		return kind, domain.SkipPayload{PayloadVersion: version, ForCardSeq: card, Reason: form.Get("reason"), Note: form.Get("note")}, nil
	case domain.EventFeedback:
		return kind, domain.FeedbackPayload{
			PayloadVersion: version, ForCardSeq: card, Reason: form.Get("reason"), Note: form.Get("note"),
			RequestAlternative: form.Get("alternative") == "yes",
		}, nil
	case domain.EventCorrection:
		corrected, err := strconv.ParseInt(form.Get("corrects_seq"), 10, 64)
		if err != nil || corrected < 1 {
			return "", nil, domain.ErrBadRequest
		}
		current, err := domain.ParseEventID(form.Get("expected_result_id"))
		if err != nil {
			return "", nil, err
		}
		replacement, err := fieldReadingOrAnswer(r, domain.EventKind(form.Get("replacement")), card)
		if err != nil {
			return "", nil, err
		}
		raw, err := json.Marshal(replacement)
		return kind, domain.CorrectionInput{PayloadVersion: version, CorrectsSeq: &corrected, ExpectedResultID: &current, Replacement: raw}, err
	}
	return "", nil, domain.ErrInvalidTransition
}

func fieldReadingOrAnswer(r *http.Request, kind domain.EventKind, card int64) (any, error) {
	form := r.PostForm
	version := domain.PayloadVersion{V: 1}
	if kind == domain.EventAnswer {
		return domain.AnswerPayload{PayloadVersion: version, ForCardSeq: card, Choice: form.Get("choice"), Text: form.Get("answer")}, nil
	}
	if kind != domain.EventReading {
		return nil, domain.ErrValidation
	}
	value, err := strconv.ParseFloat(form.Get("value"), 64)
	if err != nil {
		return nil, domain.ErrValidation
	}
	return domain.ReadingPayload{
		PayloadVersion: version, ForCardSeq: card,
		Quantity:            domain.Quantity{Value: value, Unit: domain.Unit(form.Get("unit"))},
		ConfirmedOutOfRange: form.Get("confirmed_out_of_range") == "yes",
	}, nil
}

func (h fieldHandlers) diagnosisConclusionPage(w http.ResponseWriter, r *http.Request) {
	id, event, err := readDiagnosisPost(r, func(r *http.Request) (domain.EventKind, any, error) {
		kind := domain.EventConclusionAccepted
		switch r.PostForm.Get("decision") {
		case "accept":
		case "reject":
			kind = domain.EventConclusionRejected
		default:
			return "", nil, domain.ErrValidation
		}
		card, err := strconv.ParseInt(r.PostForm.Get("for_card_seq"), 10, 64)
		if err != nil || card < 1 {
			return "", nil, domain.ErrBadRequest
		}
		return kind, domain.ConclusionPayload{PayloadVersion: domain.PayloadVersion{V: 1}, CardSeq: card, Reason: r.PostForm.Get("reason")}, nil
	})
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	target := ""
	if event.Kind == domain.EventConclusionAccepted {
		target = "/app/sessions/" + id.String() + "/close"
	}
	h.appendDiagnosisPage(w, r, id, event, target)
}

func (h fieldHandlers) abandonDiagnosisPage(w http.ResponseWriter, r *http.Request) {
	id, event, err := readDiagnosisPost(r, func(r *http.Request) (domain.EventKind, any, error) {
		return domain.EventAbandoned, domain.AbandonedPayload{PayloadVersion: domain.PayloadVersion{V: 1}, Reason: r.PostForm.Get("reason"), Note: r.PostForm.Get("note")}, nil
	})
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	change, err := h.features.Diagnosis.Append(r.Context(), fieldActor(r), id, event)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/app/jobs/"+change.JobID.String())
}

func (h fieldHandlers) appendDiagnosisPage(w http.ResponseWriter, r *http.Request, id domain.SessionID, event domain.Event, redirect string) {
	if _, err := h.features.Diagnosis.Append(r.Context(), fieldActor(r), id, event); err != nil {
		if problem, ok := domainValidationMessage(err); ok {
			data, getErr := h.sessionData(r, id)
			if getErr == nil {
				data.Message = problem
				h.renderDiagnosis(w, r, data, http.StatusUnprocessableEntity)
				return
			}
		}
		WriteProblem(w, r, err)
		return
	}
	if redirect != "" || r.Header.Get("HX-Request") != "true" {
		if redirect == "" {
			redirect = "/app/sessions/" + id.String()
		}
		webIdentityRedirect(w, r, redirect)
		return
	}
	h.diagnosisPage(w, r)
}

func domainValidationMessage(err error) (string, bool) {
	if detail, ok := errors.AsType[*domain.ValidationError](err); ok && len(detail.Fields) > 0 {
		return detail.Fields[0].Message, true
	}
	if errors.Is(err, domain.ErrValidation) {
		return "Check the fields and submit the step again.", true
	}
	return "", false
}

// Accepting a cause supplies no evidence of work, checks or materials.
func diagnosisFixDraft(data fieldSessionData, suggestion domain.FixDraft) domain.FixDraft {
	draft := domain.FixDraft{FaultCodes: []string{}, PartsUsed: []domain.FixPart{}}
	if data.conclusionAccepted() {
		draft.RootCause = data.State.Conclusion.Cause
		draft.FaultCodes = append(draft.FaultCodes, suggestion.FaultCodes...)
	}
	return draft
}

func (h fieldHandlers) fixDraft(w http.ResponseWriter, r *http.Request) {
	data, err := h.sessionByPath(r)
	if data.ReadOnly {
		err = domain.ErrForbidden
	}
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	draft, err := h.features.Assistant.Draft(r.Context(), fieldActor(r), data.ID, data.draftState())
	if err != nil {
		w.Header().Set("X-DuctDelta-Draft", "fallback")
		draft = domain.FixDraft{}
	}
	identityJSON(w, http.StatusOK, diagnosisFixDraft(data, draft))
}

func (h fieldHandlers) closeDiagnosisPage(w http.ResponseWriter, r *http.Request) {
	data, err := h.sessionByPath(r)
	if data.ReadOnly {
		err = domain.ErrForbidden
	}
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	form := h.newFixForm(r, "/app/sessions/"+data.ID.String()+"/close")
	if data.State.Symptom != nil {
		form.Fix.Symptom = data.State.Symptom.Text
	}
	draft, err := h.features.Assistant.Draft(r.Context(), fieldActor(r), data.ID, data.draftState())
	if err != nil {
		draft = domain.FixDraft{}
		form.Message = "The assistant draft is unavailable. Review the details and enter the repair you performed."
	}
	draft = diagnosisFixDraft(data, draft)
	form.Fix.FaultCodes = draft.FaultCodes
	form.Fix.RootCause = draft.RootCause
	form.Fix.AcceptedBrainConclusion = data.conclusionAccepted()
	if form.Fix.AcceptedBrainConclusion {
		form.Suggestions = data.State.Conclusion.Parts
	}
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Confirm fix", form.CSRF, requireBackOffice(r) == nil, fixForm(form)))
}

func (h fieldHandlers) submitDiagnosisClose(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.submitFixForm(w, r, domain.FixClose{SessionID: id}, "Confirm fix")
}

func diagnosisLabel(kind domain.EventKind) string {
	label := strings.ReplaceAll(string(kind), "_", " ")
	if label == "" {
		return "Event"
	}
	return strings.ToUpper(label[:1]) + label[1:]
}

type diagnosisHistoryEntry struct {
	Title       string
	Text        string
	Event       domain.Event
	Reading     *domain.ReadingPayload
	Answer      *domain.AnswerPayload
	Card        *domain.StepCard
	PhotoCount  int
	OriginalSeq int64
	Replaced    bool
}

func (item *diagnosisHistoryEntry) result(kind domain.EventKind, raw json.RawMessage) {
	switch kind {
	case domain.EventReading:
		var payload domain.ReadingPayload
		if json.Unmarshal(raw, &payload) == nil {
			item.Text = quantityValue(payload.Quantity.Value) + " " + string(payload.Quantity.Unit)
			item.Reading = &payload
		}
	case domain.EventAnswer:
		var payload domain.AnswerPayload
		if json.Unmarshal(raw, &payload) == nil {
			item.Text = strings.TrimSpace(payload.Choice + " " + payload.Text)
			item.Answer = &payload
		}
	}
}

func diagnosisHistory(events []domain.Event) []diagnosisHistoryEntry {
	out := make([]diagnosisHistoryEntry, 0, len(events))
	latest := make(map[int64]int)
	for _, event := range events {
		item := diagnosisHistoryEntry{Title: diagnosisLabel(event.Kind), Event: event}
		switch event.Kind {
		case domain.EventSymptom:
			var payload domain.SymptomPayload
			if json.Unmarshal(event.Payload, &payload) == nil {
				item.Text = payload.Text
				item.PhotoCount = len(payload.PhotoKeys)
			}
		case domain.EventStepCard:
			var payload domain.StepCardPayload
			if json.Unmarshal(event.Payload, &payload) == nil {
				item.Title, item.Text = payload.Card.Title, payload.Card.Instruction
				item.Card = &payload.Card
			}
		case domain.EventReading, domain.EventAnswer:
			latest[event.Seq] = len(out)
			item.OriginalSeq = event.Seq
			item.result(event.Kind, event.Payload)
		case domain.EventCorrection:
			var edit domain.CorrectionPayload
			if json.Unmarshal(event.Payload, &edit) == nil {
				if index, ok := latest[edit.CorrectsSeq]; ok {
					old := &out[index]
					old.Replaced = true
					item.OriginalSeq = edit.CorrectsSeq
					kind := domain.EventAnswer
					if old.Reading != nil {
						kind = domain.EventReading
					}
					item.Title = "Corrected " + string(kind)
					item.result(kind, edit.Replacement)
					latest[edit.CorrectsSeq] = len(out)
				}
			}
		case domain.EventPhoto:
			var photo domain.PhotoPayload
			if json.Unmarshal(event.Payload, &photo) == nil {
				item.PhotoCount, item.Text = 1, photo.Caption
			}
		case domain.EventTranscript:
			var transcript domain.TranscriptPayload
			if json.Unmarshal(event.Payload, &transcript) == nil {
				item.Text = transcript.Text
			}
		case domain.EventNote:
			var payload domain.NotePayload
			if json.Unmarshal(event.Payload, &payload) == nil {
				item.Text = payload.Text
			}
		case domain.EventSkip:
			var payload domain.SkipPayload
			if json.Unmarshal(event.Payload, &payload) == nil {
				item.Text = strings.ReplaceAll(payload.Reason, "_", " ") + " " + payload.Note
			}
		case domain.EventFeedback:
			var payload domain.FeedbackPayload
			if json.Unmarshal(event.Payload, &payload) == nil {
				item.Text = strings.ReplaceAll(payload.Reason, "_", " ") + " " + payload.Note
			}
		case domain.EventError:
			var payload domain.ErrorPayload
			if json.Unmarshal(event.Payload, &payload) == nil {
				item.Text = payload.Message
			}
		}
		out = append(out, item)
	}
	return out
}

func fieldCitationURL(citation domain.Citation) string {
	if !citation.Verified {
		return ""
	}
	switch citation.Source {
	case domain.SourcePage:
		if _, err := domain.ParsePageID(citation.ID); err == nil {
			return "/app/library/pages/" + citation.ID
		}
	case domain.SourceFixRecord:
		if _, err := domain.ParseFixRecordID(citation.ID); err == nil {
			return "/app/fix-records/" + citation.ID
		}
	}
	return ""
}

func (data fieldSessionData) conclusionAccepted() bool {
	return domain.AcceptedFieldConclusion(data.State, data.Events)
}

func (data fieldSessionData) draftState() domain.State {
	state := data.State
	if !data.conclusionAccepted() {
		state.Conclusion = nil
	}
	return state
}
