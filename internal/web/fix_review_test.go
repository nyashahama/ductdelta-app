package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type reviewCapture struct {
	app.FieldRepository
	got domain.FixReview
}

func (s *reviewCapture) ReviewFix(_ context.Context, _ auth.Principal, input domain.FixReview, _ string) (domain.ConfirmedFix, error) {
	s.got = input
	return domain.ConfirmedFix{TeamNote: *input.TeamNote}, nil
}

func TestReviewDecisionAPI(t *testing.T) {
	creds, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	repo := &reviewCapture{}
	RegisterField(mux, app.NewField(repo), creds)
	request := func(role auth.Role, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "/v1/fix-records/01999724-7596-7707-8a20-fd53f31d5d03/review", strings.NewReader(body))
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{Principal: auth.Principal{
			TenantID: domain.TenantID{1}, UserID: domain.UserID{2}, Role: role,
		}}))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("If-Match", `"3"`)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("status %d, want %d: %s", w.Code, status, w.Body.String())
		}
		return w.Body.String()
	}
	const body = `{"outcome_override":"held","team_note":"Check return visits","note":"Private confirmation","minutes":8}`
	request(auth.Tech, body, http.StatusForbidden)
	request(auth.Lead, `{"outcome_override":"held","note":" "}`, http.StatusUnprocessableEntity)
	request(auth.Admin, `{"minutes":1441}`, http.StatusUnprocessableEntity)
	got := request(auth.Lead, body, http.StatusOK)
	if !strings.Contains(got, "Check return visits") || strings.Contains(got, "Private confirmation") ||
		repo.got.Version != 3 || repo.got.Minutes == nil || *repo.got.Minutes != 8 {
		t.Fatalf("review audience or fields incorrect: %s %+v", got, repo.got)
	}
}
