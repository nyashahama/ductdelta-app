package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

const mobileMutationWorkTimeout = 14 * time.Second

type syncMutation struct {
	ID         string          `json:"id"`
	ResourceID string          `json:"resource_id"`
	Method     string          `json:"method"`
	Path       string          `json:"path"`
	IfMatch    string          `json:"if_match"`
	Key        string          `json:"idempotency_key"`
	Body       json.RawMessage `json:"body"`
}
type syncResult struct {
	ID      string          `json:"id"`
	Status  int             `json:"status"`
	Body    json.RawMessage `json:"body,omitempty"`
	Problem *problemBody    `json:"problem,omitempty"`
	finish  func(context.Context) syncResult
}

func syncFailure(r *http.Request, id string, status int, code string) syncResult {
	return syncResult{ID: id, Status: status, Problem: &problemBody{Type: "/errors/" + strings.ReplaceAll(code, "_", "-"), Title: http.StatusText(status), Code: code, Status: status, RequestID: requestID(r.Context())}}
}

// RegisterSync dispatches each mutation to its normal handler with the
// authenticated request context. A batch with repeated writes to one
// diagnostic session commits before any of those writes launch generation.
func RegisterSync(mux *http.ServeMux, diagnosis *app.Diagnosis) {
	mux.HandleFunc("POST /v1/sync", func(w http.ResponseWriter, r *http.Request) {
		var batch struct {
			Mutations []syncMutation `json:"mutations"`
		}
		if err := decodeIdentityBody(r, &batch); err != nil {
			WriteProblem(w, r, err)
			return
		}
		if len(batch.Mutations) < 1 || len(batch.Mutations) > 100 {
			WriteProblem(w, r, domain.ErrValidation)
			return
		}
		// Reserve response time within the 15-second mobile request budget.
		ctx, cancel := context.WithTimeout(r.Context(), mobileMutationWorkTimeout)
		defer cancel()
		var results []syncResult
		grouped := groupedSessionWrites(mux, batch.Mutations)
		principal, authErr := Principal(r)
		runItem := app.SyncItem
		if !grouped && authErr == nil && diagnosis != nil {
			runItem = func(ctx context.Context, apply func(context.Context) error) error {
				return diagnosis.SyncMediaItem(ctx, principal, apply)
			}
		}
		apply := func(ctx context.Context) error {
			var err error
			results, err = replayMutations(r.WithContext(ctx), mux, batch.Mutations, runItem)
			return err
		}
		var err error
		if grouped {
			if authErr != nil {
				WriteProblem(w, r, authErr)
				return
			}
			if diagnosis == nil {
				WriteProblem(w, r, domain.ErrDegraded)
				return
			}
			err = diagnosis.SyncBatch(ctx, principal, apply)
		} else {
			err = apply(ctx)
		}
		if err != nil {
			if r.Context().Err() == nil {
				if errors.Is(err, context.DeadlineExceeded) {
					err = domain.ErrDegraded
				}
				WriteProblem(w, r, err)
			}
			return
		}
		for i, result := range results {
			if r.Context().Err() != nil {
				return
			}
			if result.finish != nil {
				results[i] = result.finish(ctx)
			}
		}
		identityJSON(w, 200, map[string]any{"results": results})
	})
}

var errRejectedSyncItem = errors.New("rejected sync item")

func replayMutations(r *http.Request, mux *http.ServeMux, mutations []syncMutation, runItem func(context.Context, func(context.Context) error) error) ([]syncResult, error) {
	results := make([]syncResult, 0, len(mutations))
	failed := map[string]bool{}
	for _, m := range mutations {
		if err := r.Context().Err(); err != nil {
			return nil, err
		}
		resource := m.ResourceID
		if resource != "" {
			id, err := uuid.Parse(resource)
			if err != nil || id == uuid.Nil {
				results = append(results, syncFailure(r, m.ID, 400, "bad_request"))
				continue
			}
			resource = id.String()
		}
		if resource != "" && failed[resource] {
			results = append(results, syncFailure(r, m.ID, 424, "dependency_failed"))
			continue
		}
		var result syncResult
		err := runItem(r.Context(), func(ctx context.Context) error {
			result = dispatchMutation(r.WithContext(ctx), m, mux)
			if result.Status >= 400 {
				return errRejectedSyncItem
			}
			return nil
		})
		if err != nil && !errors.Is(err, errRejectedSyncItem) {
			return nil, err
		}
		results = append(results, result)
		// An unavailable prerequisite is still missing. Keep later changes
		// for this resource retryable instead of producing spurious 404s.
		if resource != "" && result.Status >= 400 {
			failed[resource] = true
		}
	}
	return results, r.Context().Err()
}

func groupedSessionWrites(mux *http.ServeMux, mutations []syncMutation) bool {
	generating := make(map[domain.SessionID]bool)
	for _, m := range mutations {
		id, generatesCard := syncSessionTarget(mux, m)
		if id.IsZero() {
			continue
		}
		if generating[id] {
			return true
		}
		generating[id] = generatesCard
	}
	return false
}

func syncSessionTarget(mux *http.ServeMux, m syncMutation) (domain.SessionID, bool) {
	var id domain.SessionID
	if m.Method != http.MethodPost {
		return id, false
	}
	u := mutationURL(m.Path)
	if u == nil {
		return id, false
	}
	_, pattern := mux.Handler(&http.Request{Method: m.Method, URL: u})
	switch pattern {
	case "POST /v1/sessions":
		var input struct {
			ID domain.SessionID `json:"id"`
		}
		if json.Unmarshal(m.Body, &input) != nil {
			return id, false
		}
		return input.ID, true
	case "POST /v1/sessions/{id}/events", "POST /v1/sessions/{id}/conclusion", "POST /v1/sessions/{id}/abandon", "POST /v1/sessions/{id}/close":
		id, _ = domain.ParseSessionID(strings.Split(u.Path, "/")[3])
	default:
		return id, false
	}
	var input struct {
		Decision string           `json:"decision"`
		Kind     domain.EventKind `json:"kind"`
		Payload  struct {
			ForCardSeq         int64 `json:"for_card_seq"`
			RequestAlternative bool  `json:"request_alternative"`
		} `json:"payload"`
	}
	if json.Unmarshal(m.Body, &input) != nil {
		return id, false
	}
	switch pattern {
	case "POST /v1/sessions/{id}/conclusion":
		return id, input.Decision == "reject"
	case "POST /v1/sessions/{id}/events":
		switch input.Kind {
		case domain.EventReading, domain.EventAnswer, domain.EventSkip, domain.EventCorrection, domain.EventResumed:
			return id, true
		case domain.EventFeedback:
			return id, input.Payload.RequestAlternative
		case domain.EventPhoto, domain.EventAudio:
			return id, input.Payload.ForCardSeq > 0
		}
	}
	return id, false
}

func mutationURL(raw string) *url.URL {
	u, err := url.ParseRequestURI(raw)
	if err != nil || u.IsAbs() || u.Host != "" || u.EscapedPath() != u.Path || u.RawQuery != "" || u.ForceQuery || path.Clean(u.Path) != u.Path || !strings.HasPrefix(u.Path, "/v1/") {
		return nil
	}
	return u
}

func offlineOperation(pattern string) bool {
	switch pattern {
	case "POST /v1/jobs", "PATCH /v1/jobs/{id}", "POST /v1/jobs/{id}/cancel", "POST /v1/jobs/{id}/reopen", "POST /v1/jobs/{id}/close",
		"POST /v1/sites", "PATCH /v1/sites/{id}", "POST /v1/assets", "PATCH /v1/assets/{id}",
		"POST /v1/sessions", "POST /v1/sessions/{id}/events", "POST /v1/sessions/{id}/conclusion", "POST /v1/sessions/{id}/abandon", "POST /v1/sessions/{id}/close",
		"PATCH /v1/fix-records/{id}", "POST /v1/fix-records/{id}/review":
		return true
	}
	return false
}

type deferredSyncResponseKey struct{}

type mutationResponse struct {
	finish  func(context.Context, http.ResponseWriter)
	headers http.Header
	data    bytes.Buffer
	status  int
}

func (w *mutationResponse) Header() http.Header { return w.headers }
func (w *mutationResponse) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}
func (w *mutationResponse) Write(p []byte) (int, error) { w.WriteHeader(200); return w.data.Write(p) }

func dispatchMutation(r *http.Request, m syncMutation, mux *http.ServeMux) syncResult {
	bad := syncFailure(r, m.ID, 400, "bad_request")
	id, err := uuid.Parse(m.ID)
	if err != nil || id.Version() != 7 || (m.Method != "POST" && m.Method != "PATCH") {
		return bad
	}
	payload := bytes.TrimSpace(m.Body)
	if len(payload) == 0 || payload[0] != '{' {
		return bad
	}
	u := mutationURL(m.Path)
	if u == nil {
		return bad
	}
	if m.Key == "" {
		m.Key = id.String()
	}
	if m.Key != "" {
		k, err := uuid.Parse(m.Key)
		if err != nil || k.Version() != 7 {
			return bad
		}
	}
	req := r.Clone(r.Context())
	req.Method = m.Method
	req.URL = u
	req.RequestURI = u.RequestURI()
	req.Pattern = ""
	req.Body = io.NopCloser(bytes.NewReader(payload))
	req.GetBody = nil
	req.ContentLength = int64(len(payload))
	req.Form = nil
	req.PostForm = nil
	req.MultipartForm = nil
	// Match the registered endpoint before dispatching. A batch can contain only
	// field operations whose underlying write supports replay.
	_, pattern := mux.Handler(req)
	if !offlineOperation(pattern) {
		return bad
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Del("Content-Length")
	req.Header.Del("Idempotency-Key")
	req.Header.Del("If-Match")
	if m.Key != "" {
		req.Header.Set("Idempotency-Key", m.Key)
	}
	if m.IfMatch != "" {
		req.Header.Set("If-Match", m.IfMatch)
	}
	w := &mutationResponse{headers: make(http.Header)}
	// A voice note can be committed even if speech is down. Defer
	// transcription in every batch so that only a failed write can
	// prevent the technician's next change to the same session.
	req = req.WithContext(context.WithValue(req.Context(), deferredSyncResponseKey{}, w))
	mux.ServeHTTP(w, req)
	result := readMutationResponse(r, m.ID, w)
	if w.finish != nil && result.Status < 300 {
		result.finish = func(ctx context.Context) syncResult {
			resumed := &mutationResponse{headers: make(http.Header)}
			w.finish(ctx, resumed)
			return readMutationResponse(r, m.ID, resumed)
		}
	}
	return result
}

func readMutationResponse(r *http.Request, id string, w *mutationResponse) syncResult {
	if w.status == 0 {
		w.status = 200
	}
	if w.status >= 400 {
		var p problemBody
		if err := json.Unmarshal(w.data.Bytes(), &p); err == nil && p.Code != "" {
			return syncResult{ID: id, Status: w.status, Problem: &p}
		}
		switch w.status {
		case 404:
			return syncFailure(r, id, 404, "not_found")
		case 405:
			return syncFailure(r, id, 400, "bad_request")
		}
		return syncFailure(r, id, 500, "internal")
	}
	if w.status < 200 || w.status >= 300 {
		return syncFailure(r, id, 400, "bad_request")
	}
	var body json.RawMessage
	if err := json.NewDecoder(&w.data).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
		return syncFailure(r, id, 500, "internal")
	}
	return syncResult{ID: id, Status: w.status, Body: body}
}
