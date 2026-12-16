package web

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type SessionNotifier interface {
	Subscribe(context.Context, domain.SessionID) (<-chan app.DiagnosisNotice, error)
}

type sessionRoutes struct {
	diagnosis *app.Diagnosis
	hub       SessionNotifier
}

type sessionEndpoint func(http.ResponseWriter, *http.Request, auth.Principal) error

// RegisterSessions attaches diagnosis routes. Authenticate must enforce CSRF
// for cookie-authenticated writes as well as resolve the live principal.
func RegisterSessions(mux *http.ServeMux, diagnosis *app.Diagnosis, hub SessionNotifier, authenticate func(*http.Request) (auth.Principal, error)) {
	s := sessionRoutes{diagnosis: diagnosis, hub: hub}
	protect := func(handler sessionEndpoint) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			p, err := authenticate(r)
			if err == nil {
				err = handler(w, r, p)
			}
			if err != nil {
				WriteProblem(w, r, err)
			}
		}
	}
	mux.HandleFunc("POST /v1/jobs/{id}/symptom-transcript", protect(s.transcribeSymptom))
	mux.HandleFunc("POST /v1/sessions", protect(s.start))
	mux.HandleFunc("GET /v1/sessions/{id}", protect(s.get))
	mux.HandleFunc("POST /v1/sessions/{id}/events", protect(s.append))
	mux.HandleFunc("GET /v1/sessions/{id}/events/{event}/photos/{number}", protect(s.photo))
	mux.HandleFunc("POST /v1/sessions/{id}/conclusion", protect(s.conclusion))
	mux.HandleFunc("POST /v1/sessions/{id}/abandon", protect(s.abandon))
	mux.HandleFunc("GET /v1/sessions/{id}/stream", protect(s.stream))
	mux.HandleFunc("GET /v1/sessions/{id}/help", protect(s.visitHelp))
	mux.HandleFunc("POST /v1/sessions/{id}/help", protect(s.askLead))
	mux.HandleFunc("POST /v1/sessions/{id}/help/{request}/cancel", protect(s.cancelHelp))
	mux.HandleFunc("GET /v1/help", protect(s.leadInbox))
	mux.HandleFunc("GET /v1/help/{request}", protect(s.assignedHelp))
	mux.HandleFunc("POST /v1/help/{request}/respond", protect(s.respondToHelp))
}

func readSessionBody[T any](w http.ResponseWriter, r *http.Request) (T, error) {
	var input T
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&input); err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			return input, domain.ErrTooLarge
		}
		return input, domain.ErrBadRequest
	}
	var extra any
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		return input, domain.ErrBadRequest
	}
	return input, nil
}

type storedStep struct {
	domain.StepCard
	Seq        int64 `json:"seq"`
	StepNumber int   `json:"step_number"`
	ForSeq     int64 `json:"for_seq"`
	domain.CardValidation
}

func storedStepFrom(event domain.Event) (storedStep, error) {
	var p domain.StepCardPayload
	err := json.Unmarshal(event.Payload, &p)
	p = p.FieldStep()
	return storedStep{StepCard: p.Card, Seq: event.Seq, StepNumber: p.StepNumber, ForSeq: p.ForSeq, CardValidation: p.Validation}, err
}

func writeSessionJSON(w http.ResponseWriter, status int, body any) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(raw)
	return nil
}

func writePosition(w http.ResponseWriter, result app.DiagnosisChange) error {
	return writePositionWithTranscript(w, result, "")
}

func writePositionWithTranscript(w http.ResponseWriter, result app.DiagnosisChange, transcript string) error {
	if domain.UnsafeFrom(result.Events) != 0 {
		session, err := app.FieldSession(result.StoredSession)
		if err != nil {
			return err
		}
		result.StoredSession = session
	}
	pos := struct {
		Session    app.DiagnosisSession `json:"session"`
		Event      *domain.Event        `json:"event,omitempty"`
		Position   string               `json:"position"`
		Card       *storedStep          `json:"card,omitempty"`
		Transcript string               `json:"transcript_status,omitempty"`
	}{Session: result.StoredSession, Event: result.Event, Position: "unavailable", Transcript: transcript}
	pos.Session.Events = nil
	switch {
	case result.Status == domain.SessionClosed || result.Status == domain.SessionAbandoned:
		pos.Position = "closed"
	case result.Status == domain.SessionConcluded:
		pos.Position = "concluded"
	case result.Pending:
		pos.Position = "pending"
	case result.State.Awaiting != nil:
		pos.Position = "card"
	}
	if result.State.Awaiting != nil && (pos.Position == "card" || pos.Position == "concluded") {
		for _, event := range result.Events {
			if event.Seq == result.State.Awaiting.CardSeq {
				card, err := storedStepFrom(event)
				if err != nil {
					return err
				}
				pos.Card = &card
				break
			}
		}
	}
	status := http.StatusOK
	if result.Created {
		status = http.StatusCreated
	}
	return writeSessionJSON(w, status, pos)
}

func (s sessionRoutes) transcribeSymptom(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		return err
	}
	input, err := readSessionBody[app.SymptomRecording](w, r)
	if err != nil {
		return err
	}
	preview, err := s.diagnosis.TranscribeSymptom(r.Context(), p, id, input)
	if err != nil {
		return err
	}
	return writeSessionJSON(w, http.StatusOK, preview)
}

func (s sessionRoutes) start(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	input, err := readSessionBody[app.DiagnosisStart](w, r)
	if err != nil {
		return err
	}
	result, err := s.diagnosis.Start(r.Context(), p, input)
	if err != nil {
		return err
	}
	return writePosition(w, result)
}
func (s sessionRoutes) get(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return err
	}
	result, err := s.diagnosis.Get(r.Context(), p, id)
	if err != nil {
		return err
	}
	return writeSessionJSON(w, http.StatusOK, result)
}

func (s sessionRoutes) photo(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	session, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return err
	}
	event, err := domain.ParseEventID(r.PathValue("event"))
	if err != nil {
		return err
	}
	number, err := strconv.ParseUint(r.PathValue("number"), 10, 31)
	if err != nil || number == 0 {
		return domain.ErrBadRequest
	}
	image, contentType, err := s.diagnosis.VisitPhoto(r.Context(), p, session, event, int(number))
	if err != nil {
		return err
	}
	writePrivatePhoto(w, image, contentType)
	return nil
}

func (s sessionRoutes) append(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	event, err := readSessionBody[struct {
		ID              domain.EventID   `json:"id"`
		Kind            domain.EventKind `json:"kind"`
		Payload         json.RawMessage  `json:"payload"`
		ClientCreatedAt json.RawMessage  `json:"client_created_at,omitempty"`
	}](w, r)
	if err != nil {
		return err
	}
	switch event.Kind {
	case domain.EventPhoto, domain.EventAudio, domain.EventReading, domain.EventAnswer, domain.EventSkip, domain.EventCorrection,
		domain.EventFeedback, domain.EventNote, domain.EventResumed:
	default:
		return domain.ErrInvalidTransition
	}
	result := domain.Event{ID: event.ID, Kind: event.Kind, Payload: event.Payload}
	if len(event.ClientCreatedAt) > 0 {
		if err := json.Unmarshal(event.ClientCreatedAt, &result.ClientCreatedAt); err != nil {
			return domain.ErrBadRequest
		}
	}
	return s.appendThen(w, r, p, result, false)
}

func (s sessionRoutes) appendThen(w http.ResponseWriter, r *http.Request, p auth.Principal, event domain.Event, abandon bool) error {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return err
	}
	if deferred, ok := r.Context().Value(deferredSyncResponseKey{}).(*mutationResponse); ok && event.Kind == domain.EventAudio {
		return s.stageSyncAudio(w, r, p, id, event, deferred)
	}
	ctx := r.Context()
	if event.Kind == domain.EventAudio {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, mobileMutationWorkTimeout)
		defer cancel()
	}
	result, err := s.diagnosis.Append(ctx, p, id, event)
	if err != nil {
		return err
	}
	if abandon {
		// Preserve the session-shaped reply for older phones. The terminal
		// event lets an offline client keep the reason without another read.
		result.StoredSession.Events = nil
		return writeSessionJSON(w, http.StatusOK, struct {
			app.DiagnosisSession
			Event *domain.Event `json:"event"`
		}{result.StoredSession, result.Event})
	}
	return writePosition(w, result)
}
func (s sessionRoutes) stageSyncAudio(w http.ResponseWriter, r *http.Request, p auth.Principal, id domain.SessionID, event domain.Event, deferred *mutationResponse) error {
	staged, err := s.diagnosis.RecordSyncAudio(r.Context(), p, id, event)
	if err != nil {
		return err
	}
	deferred.finish = func(ctx context.Context, w http.ResponseWriter) {
		result, err := s.diagnosis.Append(ctx, p, id, event)
		result.Created = staged.Created
		switch {
		case err == nil:
			err = writePosition(w, result)
		case errors.Is(err, domain.ErrInvalidTransition) && result.Event != nil:
			// The clip committed, but this session can no longer transcribe it.
			err = writePositionWithTranscript(w, result, "unavailable")
		case !errors.Is(err, domain.ErrDegraded):
			// The accepted event remains safe to retry. Post-commit media errors
			// cannot invalidate the other writes in the committed group.
			err = &domain.DegradedError{DegradedFeatures: []string{"typed_input"}}
		}
		if err != nil {
			WriteProblem(w, r.WithContext(ctx), err)
		}
	}
	return writePosition(w, staged)
}

func (s sessionRoutes) conclusion(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	input, err := readSessionBody[struct {
		EventID  domain.EventID `json:"event_id"`
		Decision string         `json:"decision"`
		CardSeq  *int64         `json:"card_seq"`
		Reason   string         `json:"reason"`
	}](w, r)
	if err != nil {
		return err
	}
	var kind domain.EventKind
	switch input.Decision {
	case "accept":
		kind = domain.EventConclusionAccepted
	case "reject":
		kind = domain.EventConclusionRejected
	default:
		return domain.ErrValidation
	}
	payload := domain.ConclusionPayload{PayloadVersion: domain.PayloadVersion{V: 1}, Reason: input.Reason}
	if input.CardSeq != nil {
		if *input.CardSeq < 1 {
			return domain.ErrValidation
		}
		payload.CardSeq = *input.CardSeq
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return s.appendThen(w, r, p, domain.Event{ID: input.EventID, Kind: kind, Payload: data}, false)
}
func (s sessionRoutes) abandon(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	input, err := readSessionBody[struct {
		EventID domain.EventID `json:"event_id"`
		Reason  string         `json:"reason"`
		Note    string         `json:"note"`
	}](w, r)
	if err != nil {
		return err
	}
	data, err := json.Marshal(domain.AbandonedPayload{PayloadVersion: domain.PayloadVersion{V: 1}, Reason: input.Reason, Note: input.Note})
	if err != nil {
		return err
	}
	return s.appendThen(w, r, p, domain.Event{ID: input.EventID, Kind: domain.EventAbandoned, Payload: data}, true)
}
