package email

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestTemplatesAndDelivery(t *testing.T) {
	tests := []struct {
		template              string
		vars                  map[string]string
		wantSubject, contains string
	}{
		{"sign_in_code", map[string]string{"Code": "001234"}, "Your DuctDelta sign-in code: 001234", "10 minutes"},
		{"user_invite", map[string]string{"TenantName": "Air & Heat", "Role": "tech"}, "You've been invited to Air & Heat on DuctDelta", "https://app.example.test/app/sign-in?email=tech%2Bdemo%40example.test"},
		{"export_ready", map[string]string{"ExportID": "0199e63c-09c5-7001-8000-000000000001"}, "Your DuctDelta data export is ready", "/admin/exports/0199e63c-09c5-7001-8000-000000000001"},
	}
	for _, tc := range tests {
		t.Run(tc.template, func(t *testing.T) {
			m := domain.EmailMessage{Template: tc.template, To: "tech+demo@example.test", IdempotencyKey: "event-1", Vars: tc.vars}
			body, err := Render("https://app.example.test", m)
			if err != nil || body.Subject != tc.wantSubject || !strings.Contains(body.Text, tc.contains) || !strings.Contains(body.HTML, tc.contains) {
				t.Fatalf("%+v %v", body, err)
			}
			if tc.template == "user_invite" && strings.Contains(body.HTML, "Air & Heat") {
				t.Fatal("tenant name is unescaped")
			}
			hits := 0
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits++
				if r.Method != "POST" || r.URL.Path != "/emails" || r.Header.Get("Authorization") != "Bearer test" || r.Header.Get("Idempotency-Key") != "event-1" {
					t.Error("incorrect provider request")
				}
				var req struct {
					To                        []string
					From, Subject, Text, HTML string
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.To) != 1 || req.To[0] != m.To || req.HTML != body.HTML || req.Text != body.Text || req.From != "sender@example.test" || req.Subject != body.Subject {
					t.Error("message mismatch", err)
				}
				if hits == 1 {
					w.WriteHeader(503)
					return
				}
				_, _ = w.Write([]byte(`{"id":"accepted"}`))
			}))
			defer api.Close()
			sender := resendSender{client: api.Client(), endpoint: api.URL + "/emails", key: "test", from: "sender@example.test"}
			if err := sender.Send(context.Background(), m, body); err == nil {
				t.Fatal("provider failure lost")
			}
			if err := sender.Send(context.Background(), m, body); err != nil {
				t.Fatal(err)
			}
		})
	}
}
