package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
)

func TestHelpUsesCompanyTimeWithoutBrowserReinterpretation(t *testing.T) {
	for _, tc := range []struct{ zone, stamp, want string }{
		{"America/Los_Angeles", "2026-11-01T08:30:00Z", "1 Nov 2026, 01:30 UTC-07:00"},
		{"America/Los_Angeles", "2026-11-01T09:30:00Z", "1 Nov 2026, 01:30 UTC-08:00"},
		{"Asia/Kolkata", "2026-12-31T19:00:00Z", "1 Jan 2027, 00:30 UTC+05:30"},
		{"Missing/Zone", "2026-12-31T19:00:00Z", "31 Dec 2026, 19:00 UTC"},
		{"Local", "2026-12-31T19:00:00Z", "31 Dec 2026, 19:00 UTC"},
	} {
		t.Run(tc.zone+"/"+tc.stamp, func(t *testing.T) {
			var session auth.Session
			session.Tenant.TimeZone = tc.zone
			ctx := context.WithValue(t.Context(), authenticatedKey{}, session)
			req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/admin/help", nil)
			w := httptest.NewRecorder()
			at, err := time.Parse(time.RFC3339, tc.stamp)
			if err != nil {
				t.Fatal(err)
			}
			renderIdentityHTML(w, req, http.StatusOK, helpTime(at))
			body := w.Body.String()
			if !strings.Contains(body, tc.want) || !strings.Contains(body, `datetime="`+tc.stamp+`"`) {
				t.Errorf("office saw %s, want %s at the same instant", body, tc.want)
			}
		})
	}
}
