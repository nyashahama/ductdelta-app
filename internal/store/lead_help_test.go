package store_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

func TestNamedHelpRequestHTTP(t *testing.T) {
	ctx := t.Context()
	f := openFieldTest(t)
	peer := func(role auth.Role) auth.Principal {
		t.Helper()
		var user domain.UserID
		if err := f.owner.QueryRow(ctx, `INSERT INTO users (tenant_id,name,email,role)
            VALUES($1,'Colleague',$2,$3) RETURNING id`, f.tech.TenantID.String(), string(role)+"@example.test", role).Scan(&user); err != nil {
			t.Fatal(err)
		}
		return auth.Principal{TenantID: f.tech.TenantID, UserID: user, Role: role}
	}
	admin, colleague := peer(auth.Admin), peer(auth.Tech)
	id, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	start, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: id, JobID: createFixJob(t, f), Symptom: "Fan stops", Source: "typed"})
	if err != nil || start.Lease == nil {
		t.Fatalf("session: %v", err)
	}
	service := app.NewDiagnosis(f.sessions, nil, ctx, nil)
	mux := http.NewServeMux()
	var actor auth.Principal
	web.RegisterSessions(mux, service, nil, func(_ *http.Request) (auth.Principal, error) { return actor, nil })
	const first = "01999724-7596-7707-8a20-fd53f31d5d08"
	const next = "01999724-7596-7707-8a20-fd53f31d5d09"
	const last = "01999724-7596-7707-8a20-fd53f31d5d10"
	const queue = "/v1/help"
	path := "/v1/sessions/" + id.String() + "/help"
	call := func(who auth.Principal, target, body string, want int) string {
		t.Helper()
		actor = who
		method := "GET"
		if body != "" {
			method = "POST"
		}
		req := httptest.NewRequestWithContext(ctx, method, target, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != want || !json.Valid(w.Body.Bytes()) || want < 300 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s as %s = %d, want %d: %s", method, target, who.Role, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	contains := func(raw string, expected ...string) {
		t.Helper()
		for _, term := range expected {
			if !strings.Contains(raw, term) {
				t.Errorf("missing %q in %s", term, raw)
			}
		}
	}
	payload := func(request string, recipient auth.Principal) string {
		return fmt.Sprintf(`{"id":"%s","recipient_id":"%s","question":"Which reading should I verify?"}`, request, recipient.UserID)
	}
	state := call(f.tech, path, "", 200)
	contains(state, f.lead.UserID.String(), admin.UserID.String(), `"requests":[]`)
	if strings.Contains(state, colleague.UserID.String()) || strings.Contains(state, "@example.test") {
		t.Fatal("unnecessary roster data")
	}
	call(f.other, path, "", 404)
	call(colleague, path, "", 403)
	call(f.lead, path, "", 403)
	call(f.tech, queue, "", 403)
	body := payload(first, f.lead)
	for _, target := range []auth.Principal{f.tech, f.other, colleague} {
		call(f.tech, path, payload(first, target), 422)
	}
	call(f.tech, path, strings.Replace(body, "Which reading should I verify?", "   ", 1), 422)
	call(colleague, path, body, 403)
	contains(call(f.tech, path, body, 201), first, `"status":"sent"`)
	call(f.tech, path, body, 200)
	call(f.tech, path, payload(first, admin), 409)
	call(f.tech, path, payload(next, admin), 409)
	contains(call(f.lead, queue, "", 200), first, "Which reading", "Synthetic site", "YSC")
	contains(call(admin, queue, "", 200), `"items":[]`)
	detail := queue + "/" + first
	call(admin, detail, "", 404)
	call(f.tech, detail, "", 403)
	call(admin, detail+"/respond", `{"action":"acknowledge"}`, 404)
	for range 2 {
		call(f.lead, detail+"/respond", `{"action":"acknowledge"}`, 200)
	}
	contains(call(f.tech, path, "", 200), `"status":"acknowledged"`)
	call(f.lead, detail+"/respond", `{"action":"reply","reply":" "}`, 422)
	answer := `{"action":"reply","reply":"Please confirm the display code."}`
	for range 2 {
		call(f.lead, detail+"/respond", answer, 200)
	}
	call(f.lead, detail+"/respond", strings.Replace(answer, "display", "other", 1), 409)
	call(f.tech, path+"/"+first+"/cancel", "{}", 409)
	contains(call(f.tech, path, "", 200), `"status":"answered"`, "Please confirm the display code.", `"acknowledged_at"`, `"answered_at"`)
	contains(call(f.lead, queue, "", 200), `"items":[]`)
	call(f.tech, path, payload(next, f.lead), 201)
	runSQL(t, ctx, f.owner, `UPDATE users SET active=false, deactivated_at=now() WHERE id=$1`, f.lead.UserID.String())
	contains(call(f.tech, path, "", 200), `"recipient_active":false`)
	call(f.tech, path, payload(next, f.lead), 200)
	for range 2 {
		call(f.tech, path+"/"+next+"/cancel", "{}", 200)
	}
	call(f.tech, path, payload(last, f.lead), 422)
	call(f.tech, path, payload(last, admin), 201)
	eventID, _ := domain.ParseEventID("01999724-7596-7707-8a20-fd53f31d5d11")
	if _, err = f.sessions.Append(ctx, f.tech, id, domain.Event{ID: eventID, Kind: domain.EventAbandoned, Payload: []byte(`{"v":1,"reason":"other"}`)}); err != nil {
		t.Fatal(err)
	}
	contains(call(f.tech, path, "", 200), `"status":"ended"`, `"recipients":[]`, `"status":"cancelled"`)
	call(f.tech, path, payload(last, admin), 200)
	call(admin, queue+"/"+last+"/respond", answer, 409)
	contains(call(admin, queue, "", 200), `"items":[]`)
	original, err := f.sessions.Get(ctx, f.tech, id)
	if err != nil || len(original.Events) != 2 {
		t.Fatalf("help changed diagnostic transcript: %v", err)
	}
	var count int
	if err := f.owner.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE subject_type='lead_request' AND detail::text NOT LIKE '%reading%' AND detail::text NOT LIKE '%display%'`).Scan(&count); err != nil || count != 6 {
		t.Fatalf("audit count %d: %v", count, err)
	}
}
