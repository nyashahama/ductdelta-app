package store_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

const retryStreamStart = "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"fixture\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"claude-opus-5-5\",\"content\":[],\"usage\":{\"input_tokens\":20,\"output_tokens\":1}}}\n\n"

func TestDiagnosticStreamRetriesReserveEveryAttempt(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	for _, tc := range []struct {
		name                             string
		budget                           int
		attempts, openReservations, logs int
		stopReason, errCode              string
	}{
		{"completed retry", 50, 3, 1, 2, "end_turn", ""},
		{"budget stops retry", 4, 1, 1, 0, "", "budget_exceeded"},
		{"attempt cap", 50, 3, 3, 0, "", "brain_unavailable"},
		{"retry cannot fit caller window", 50, 1, 1, 0, "", "brain_unavailable"},
		{"redirect rejected", 50, 1, 1, 0, "", "brain_unavailable"},
		{"definitive HTTP rejection", 50, 1, 1, 0, "", "brain_unavailable"},
		{"completed refusal", 50, 1, 0, 1, "refusal", "brain_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tenant, user, site, asset, job, session := uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner),
				uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner)
			runSQL(t, ctx, owner, "INSERT INTO tenants(id,name,llm_daily_budget_usd) VALUES($1,'Fixture',$2)", tenant, tc.budget)
			runSQL(t, ctx, owner, "INSERT INTO users(id,tenant_id,email,name,role) VALUES($1,$2,$3,'Fixture','tech')", user, tenant, user+"@example.test")
			runSQL(t, ctx, owner, "INSERT INTO sites(id,tenant_id,name) VALUES($1,$2,'Fixture')", site, tenant)
			runSQL(t, ctx, owner, "INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text) VALUES($1,$2,$3,'Fixture','Fixture')", asset, tenant, site)
			runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by) VALUES($1,$2,$3,$4,$4)", job, tenant, asset, user)
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				n := int(attempts.Add(1))
				var open int
				err := owner.QueryRow(r.Context(), "SELECT count(*) FROM model_call_reservations WHERE tenant_id=$1 AND session_id=$2 AND maximum_usd=$3", tenant, session, llm.StepCallMaximumUSD).Scan(&open)
				wantOpen := n
				if tc.name == "completed retry" && n == 3 {
					// The retry settled. The unconfirmed first call and review are reserved.
					wantOpen = 2
				}
				if err != nil || open != wantOpen {
					t.Errorf("attempt %d held %d reservations: %v", n, open, err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				w.Header().Set("request-id", fmt.Sprintf("fixture-%d", n))
				switch tc.name {
				case "attempt cap":
					if n == 2 {
						w.Header().Set("Content-Type", "text/event-stream")
						_, _ = io.WriteString(w, "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"fixture\"}}\n\n")
					} else {
						http.Error(w, "Fixture overload", http.StatusServiceUnavailable)
					}
				case "retry cannot fit caller window":
					w.Header().Set("Retry-After", "120")
					http.Error(w, "Fixture throttled", http.StatusTooManyRequests)
				case "redirect rejected":
					http.Redirect(w, r, "/unexpected-redirect", http.StatusTemporaryRedirect)
				case "definitive HTTP rejection":
					http.Error(w, "Fixture auth failure", http.StatusUnauthorized)
				default:
					w.Header().Set("Content-Type", "text/event-stream")
					_, _ = io.WriteString(w, retryStreamStart)
					if n == 1 && tc.stopReason != "refusal" {
						if tc.name == "completed retry" && !testing.Short() {
							// Exercise the actual 30-second production watchdog over
							// HTTP. Allow extra time only for fixture failure reporting.
							_, _ = io.Copy(io.Discard, r.Body)
							_ = http.NewResponseController(w).Flush()
							select {
							case <-r.Context().Done():
							case <-time.After(35 * time.Second):
								t.Error("initial request did not stop after the configured progress timeout")
							}
						}
						return
					}
					if tc.stopReason != "refusal" {
						card := `{"kind":"ask","title":"Synthetic card","instruction":"Record the symptom.","safety":[],"citations":[],"hypotheses":[]}`
						if n == 3 {
							card = acceptedEvidenceReview
						}
						_, _ = fmt.Fprintf(w, "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":%q}}\n\n", card)
					}
					_, _ = fmt.Fprintf(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":%q},\"usage\":{\"output_tokens\":8}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n", tc.stopReason)
				}
			}))
			defer server.Close()
			localURL, err := url.Parse(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			// The SDK uses the default HTTP client. Restrict every request to this
			// fixture and restore the client before the next sequential subtest.
			original := http.DefaultClient
			http.DefaultClient = &http.Client{Transport: diagnosticFixtureTransport{target: localURL}}
			defer func() { http.DefaultClient = original }()

			model, err := llm.NewAnthropicSteps("fixture-key", nil)
			if err != nil {
				t.Fatal(err)
			}
			svc := app.NewDiagnosis(store.NewSessions(pool), brain.New(model, nil), ctx, nil)
			tid, _ := domain.ParseTenantID(tenant)
			uid, _ := domain.ParseUserID(user)
			jid, _ := domain.ParseJobID(job)
			sid, _ := domain.ParseSessionID(session)
			who := auth.Principal{TenantID: tid, UserID: uid, Role: auth.Tech}
			if _, err := svc.Start(ctx, who, store.StartSession{ID: sid, JobID: jid, Symptom: "Fixture"}); err != nil {
				t.Fatal(err)
			}
			svc.Wait()
			got, err := svc.Get(ctx, who, sid)
			if err != nil {
				t.Fatal(err)
			}
			var reservations, logs int
			var callIDs []string
			var stopReason, requestID string
			err = owner.QueryRow(ctx, `SELECT
				(SELECT count(*) FROM model_call_reservations WHERE tenant_id=$1 AND session_id=$2),
				count(*),array_agg(id::text ORDER BY request_id),coalesce(min(stop_reason),''),coalesce(max(request_id),'')
				FROM llm_calls WHERE tenant_id=$1 AND session_id=$2`, tenant, session).Scan(&reservations, &logs, &callIDs, &stopReason, &requestID)
			if err != nil || int(attempts.Load()) != tc.attempts || reservations != tc.openReservations || logs != tc.logs || stopReason != tc.stopReason {
				t.Fatalf("attempts=%d reservations=%d logs=%d stop=%q, error=%v", attempts.Load(), reservations, logs, stopReason, err)
			}
			if tc.logs > 0 && requestID != fmt.Sprintf("fixture-%d", tc.attempts) {
				t.Fatalf("settled request ID = %q", requestID)
			}
			if tc.errCode != "" {
				if got.State.LastError == nil || got.State.LastError.Code != tc.errCode || got.State.StepNumber != 0 {
					t.Fatalf("session did not publish %s: %+v", tc.errCode, got.State)
				}
				return
			}
			var card domain.StepCardPayload
			err = json.Unmarshal(got.Events[len(got.Events)-1].Payload, &card)
			if err != nil || got.State.StepNumber != 1 || !card.Validation.EvidenceReviewed || !slices.Equal(card.LLMCallIDs, callIDs) {
				t.Fatalf("published card did not reference settled call: %+v, %v", card, err)
			}
		})
	}
}

type diagnosticFixtureTransport struct{ target *url.URL }

func (d diagnosticFixtureTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Host != "api.anthropic.com" || (req.URL.Path != "/v1/messages" && req.URL.Path != "/unexpected-redirect") {
		return nil, fmt.Errorf("unexpected diagnostic fixture request: %s", req.URL)
	}
	clone := req.Clone(req.Context())
	clone.URL.Scheme, clone.URL.Host = d.target.Scheme, d.target.Host
	return http.DefaultTransport.RoundTrip(clone)
}
