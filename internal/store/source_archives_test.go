package store_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func enableArchiveOperator(t *testing.T, cluster *testkit.Postgres, owner *pgx.Conn) string {
	t.Helper()
	ctx := t.Context()
	bootstrap := connectOwner(t, ctx, cluster.BootstrapDSN)
	runSQL(t, ctx, bootstrap, "CREATE ROLE ductdelta_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS")
	runSQL(t, ctx, owner, `GRANT USAGE ON SCHEMA public TO ductdelta_backup;
		GRANT SELECT, UPDATE (attempted_at) ON source_archives TO ductdelta_backup;
		GRANT EXECUTE ON FUNCTION verify_source_archive(uuid,text,bytea,boolean) TO ductdelta_backup`)
	conn, err := pgx.Connect(ctx, cluster.AppDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(ctx) }()
	var canWrite, canVerify bool
	err = conn.QueryRow(ctx, `SELECT has_table_privilege('source_archives','INSERT'),
		has_function_privilege('verify_source_archive(uuid,text,bytea,boolean)','EXECUTE')`).Scan(&canWrite, &canVerify)
	if err != nil || canWrite || canVerify {
		t.Fatalf("runtime can forge archive receipt: %t %t %v", canWrite, canVerify, err)
	}
	dsn, err := url.Parse(cluster.AppDSN)
	if err != nil {
		t.Fatal(err)
	}
	dsn.User = url.User("ductdelta_backup")
	return dsn.String()
}

type archiveFixture struct {
	*blob.OriginalArchiver
	backup *libraryObjects
}

func newArchiveFixture(t *testing.T, primary *libraryObjects, legacy bool) archiveFixture {
	t.Helper()
	open := func(bucket string, objects *libraryObjects, create bool) *httptest.Server {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			key, ok := strings.CutPrefix(req.URL.Path, "/"+bucket+"/")
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			switch req.Method {
			case http.MethodGet:
				body, err := objects.Get(req.Context(), key)
				if err != nil {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				defer func() { _ = body.Close() }()
				_, _ = io.Copy(w, body)
			case http.MethodPut:
				if !create || req.Header.Get("If-None-Match") != "*" {
					w.WriteHeader(http.StatusForbidden)
					return
				}
				objects.mu.Lock()
				defer objects.mu.Unlock()
				if _, ok := objects.data[key]; ok {
					w.WriteHeader(http.StatusPreconditionFailed)
					return
				}
				body, err := io.ReadAll(req.Body)
				if err != nil {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				objects.data[key] = body
			default:
				w.WriteHeader(http.StatusForbidden)
			}
		}))
		t.Cleanup(srv.Close)
		return srv
	}
	a := open("primary", primary, false)
	backup := &libraryObjects{data: map[string][]byte{}}
	b := open("archive", backup, true)
	var verifyLegacy func(string, io.Reader) error
	if legacy {
		verifyLegacy = app.VerifyLegacyArchivePhoto
	}
	archiver, err := blob.NewOriginalArchiver(
		blob.S3Config{Endpoint: a.URL, Bucket: "primary", AccessKey: "source", SecretKey: "primary-read"},
		blob.S3Config{Endpoint: b.URL, Bucket: "archive", AccessKey: "backup", SecretKey: "archive-write"}, verifyLegacy)
	if err != nil {
		t.Fatal(err)
	}
	return archiveFixture{OriginalArchiver: archiver, backup: backup}
}

func storedSource(ctx context.Context, owner *pgx.Conn, key string) (bool, error) {
	var verified bool
	err := owner.QueryRow(ctx, `SELECT verified_at IS NOT NULL FROM source_archives WHERE source_key=$1`, key).Scan(&verified)
	return verified, err
}
