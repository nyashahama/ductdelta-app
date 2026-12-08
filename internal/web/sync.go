package web

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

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
}

func syncFailure(r *http.Request, id string, status int, code string) syncResult {
	return syncResult{ID: id, Status: status, Problem: &problemBody{Type: "/errors/" + strings.ReplaceAll(code, "_", "-"), Title: http.StatusText(status), Code: code, Status: status, RequestID: requestID(r.Context())}}
}

// RegisterSync dispatches each mutation to its normal handler with the
// authenticated request context. Domain writes and idempotency records use the
// exact same transactions as a direct POST or PATCH.
func RegisterSync(mux *http.ServeMux) {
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
		results := make([]syncResult, 0, len(batch.Mutations))
		failed := map[string]bool{}
		for _, m := range batch.Mutations {
			if err := r.Context().Err(); err != nil {
				return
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
			result := dispatchMutation(r, m, mux)
			results = append(results, result)
			if resource != "" && result.Status >= 400 && result.Status < 500 {
				failed[resource] = true
			}
		}
		identityJSON(w, 200, map[string]any{"results": results})
	})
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

type mutationResponse struct {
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
	u, err := url.ParseRequestURI(m.Path)
	if err != nil || u.IsAbs() || u.Host != "" || u.EscapedPath() != u.Path || u.RawQuery != "" || u.ForceQuery || path.Clean(u.Path) != u.Path || !strings.HasPrefix(u.Path, "/v1/") {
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
	mux.ServeHTTP(w, req)
	if w.status == 0 {
		w.status = 200
	}
	if w.status >= 400 {
		var p problemBody
		if err := json.Unmarshal(w.data.Bytes(), &p); err == nil && p.Code != "" {
			return syncResult{ID: m.ID, Status: w.status, Problem: &p}
		}
		switch w.status {
		case 404:
			return syncFailure(r, m.ID, 404, "not_found")
		case 405:
			return bad
		}
		return syncFailure(r, m.ID, 500, "internal")
	}
	if w.status < 200 || w.status >= 300 {
		return bad
	}
	var body json.RawMessage
	if err := json.NewDecoder(&w.data).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
		return syncFailure(r, m.ID, 500, "internal")
	}
	return syncResult{ID: m.ID, Status: w.status, Body: body}
}
