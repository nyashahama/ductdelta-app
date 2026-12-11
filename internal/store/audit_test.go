package store_test

import (
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5"
)

// A retry may have a different HTTP request ID. The original state change has
// exactly one audit row and its request ID matches the response that committed it.
func assertRequestAudit(t *testing.T, conn *pgx.Conn, tenant, user, action, kind, subject string, response *httptest.ResponseRecorder) {
	t.Helper()
	requestID := response.Header().Get("X-Request-ID")
	if requestID == "" {
		t.Fatal("missing HTTP request ID")
	}
	var total, matched int
	err := conn.QueryRow(t.Context(), `SELECT count(*), count(*) FILTER (
		WHERE tenant_id=$3 AND user_id=$4 AND subject_type=$5 AND request_id=$6)
		FROM audit_log WHERE action=$1 AND subject_id=$2`, action, subject, tenant, user, kind, requestID).
		Scan(&total, &matched)
	if err != nil || total != 1 || matched != 1 {
		t.Errorf("%s audit rows=%d, rows matching actor, resource and original request=%d, err=%v", action, total, matched, err)
	}
}
