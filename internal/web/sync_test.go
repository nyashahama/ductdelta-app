package web

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestSyncProcessesIndependentMutationsAndPreservesHeaders(t *testing.T) {
	const a = "01999724-7596-7707-8a20-fd53f31d5cae"
	const b = "01999724-7596-7707-8a20-fd53f31d5caf"
	const c = "01999724-7596-7707-8a20-fd53f31d5cb0"
	mux := http.NewServeMux()
	calls := 0
	mux.HandleFunc("PATCH /v1/jobs/{id}", func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("If-Match") != `"1"` || r.Header.Get("Idempotency-Key") == "" || r.Header.Get("Content-Type") != "application/json" {
			t.Fatal("missing mutation metadata")
		}
		if r.PathValue("id") == a {
			WriteProblem(w, r, &domain.VersionMismatchError{Current: 2})
			return
		}
		identityJSON(w, 200, map[string]string{"status": "open"})
	})
	RegisterSync(mux, nil)
	payload := map[string]any{"mutations": []any{
		map[string]any{"id": a, "method": "PATCH", "path": "/v1/jobs/" + a, "body": map[string]string{"reported_fault": "first"}, "if_match": `"1"`, "resource_id": a, "idempotency_key": a},
		map[string]any{"id": b, "method": "PATCH", "path": "/v1/jobs/" + a, "body": map[string]string{}, "if_match": `"1"`, "resource_id": a, "idempotency_key": b},
		map[string]any{"id": c, "method": "PATCH", "path": "/v1/jobs/" + b, "body": map[string]string{}, "if_match": `"1"`, "resource_id": b, "idempotency_key": c},
	}}
	raw, _ := json.Marshal(payload)
	r := httptest.NewRequest("POST", "/v1/sync", strings.NewReader(string(raw)))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	var result struct {
		Results []struct {
			ID      string
			Status  int
			Problem problemBody
			Body    map[string]string
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || len(result.Results) != 3 {
		t.Fatal(w.Code, w.Body, err)
	}
	if calls != 2 || w.Code != 200 || result.Results[0].Status != 412 || result.Results[0].Problem.Current != float64(2) || result.Results[1].Status != 424 || result.Results[1].Problem.Code != "dependency_failed" || result.Results[2].Body["status"] != "open" {
		t.Fatalf("%+v (calls=%d)", result, calls)
	}
}

func TestSyncAcceptsOnlyOrdinaryOfflineMutations(t *testing.T) {
	mux := http.NewServeMux()
	RegisterSync(mux, nil)
	mux.HandleFunc("POST /v1/auth/email/start", func(http.ResponseWriter, *http.Request) { t.Fatal("called public auth from batch") })
	for _, route := range []string{"POST /v1/users", "POST /v1/exports", "POST /v1/assets/identify"} {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) { identityJSON(w, 201, map[string]bool{"called": true}) })
	}
	for _, path := range []string{"/v1/sync", "/v1/auth/email/start", "/v1/users", "/v1/exports", "/v1/assets/identify", "/admin/users", "https://example.test/v1/jobs", "/v1/jobs/../sync"} {
		input := `{"mutations":[{"id":"01999724-7596-7707-8a20-fd53f31d5cae","method":"POST","path":"` + path + `","body":{}}]}`
		r := httptest.NewRequest("POST", "/v1/sync", strings.NewReader(input))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if !strings.Contains(w.Body.String(), `"status":400`) {
			t.Fatalf("%s %d %s", path, w.Code, w.Body)
		}
	}
}

func TestSyncGroupingUsesDispatchedSessionID(t *testing.T) {
	const a = "01999724-7596-7707-8a20-fd53f31d5cae"
	const b = "01999724-7596-7707-8a20-fd53f31d5caf"
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/sessions/{id}/events", func(http.ResponseWriter, *http.Request) {})
	reading := syncMutation{Method: "POST", Path: "/v1/sessions/" + a + "/events", ResourceID: b, Body: json.RawMessage(`{"kind":"reading"}`)}
	note := syncMutation{Method: "POST", Path: "/v1/sessions/" + strings.ToUpper(a) + "/events", Body: json.RawMessage(`{"kind":"note"}`)}
	other := syncMutation{Method: "POST", Path: "/v1/sessions/" + b + "/events", ResourceID: b, Body: note.Body}
	if !groupedSessionWrites(mux, []syncMutation{reading, note}) {
		t.Fatal("a later write to the same session needs grouped generation")
	}
	if groupedSessionWrites(mux, []syncMutation{reading, other}) || groupedSessionWrites(mux, []syncMutation{note, reading}) {
		t.Fatal("an unrelated session or a final reading does not need a group")
	}
}

func TestSyncDefersJobLinkWhenCreatingTheUnitIsTemporarilyUnavailable(t *testing.T) {
	const job = "01999724-7596-7707-8a20-fd53f31d5100"
	const other = "01999724-7596-7707-8a20-fd53f31d5101"
	mux := http.NewServeMux()
	RegisterSync(mux, nil)
	mux.HandleFunc("POST /v1/assets", func(w http.ResponseWriter, r *http.Request) {
		WriteProblem(w, r, domain.ErrDegraded)
	})
	mux.HandleFunc("PATCH /v1/jobs/{id}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") != other {
			t.Error("attempted to link an unconfirmed unit")
		}
		identityJSON(w, 200, map[string]string{"status": "open"})
	})
	raw, _ := json.Marshal(map[string]any{"mutations": []syncMutation{
		{ID: "01999724-7596-7707-8a20-fd53f31d5102", ResourceID: job, Method: "POST", Path: "/v1/assets", Body: json.RawMessage("{}")},
		{ID: job, ResourceID: job, Method: "PATCH", Path: "/v1/jobs/" + job, Body: json.RawMessage("{}")},
		{ID: other, ResourceID: other, Method: "PATCH", Path: "/v1/jobs/" + other, Body: json.RawMessage("{}")},
	}})
	r := httptest.NewRequest("POST", "/v1/sync", strings.NewReader(string(raw)))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	var got struct{ Results []syncResult }
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || len(got.Results) != 3 ||
		got.Results[0].Status != 503 || got.Results[1].Status != 424 || got.Results[2].Status != 200 {
		t.Fatalf("replay response = %d %s (%v)", w.Code, w.Body, err)
	}
}
