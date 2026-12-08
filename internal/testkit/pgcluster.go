package testkit

import (
	"context"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Postgres provides connections to one disposable database under distinct roles.
type Postgres struct {
	OwnerDSN     string
	AppDSN       string
	BootstrapDSN string
	binDir       string
	dataDir      string
	logPath      string
}

// StartPostgres starts a private Unix-socket-only PostgreSQL 18 cluster and
// installs pgvector. The caller applies the application migrations.
// Set DUCTDELTA_REQUIRE_POSTGRES=1 to require PostgreSQL and pgvector in tests.
func StartPostgres(t testing.TB) *Postgres {
	t.Helper()
	return startPostgres(t, nil)
}

// StartRestorePostgres suppresses server diagnostics that can contain row values
// while loading an operator's local backup.
func StartRestorePostgres(t testing.TB) *Postgres {
	t.Helper()
	return startPostgres(t, []string{"-c", "log_min_messages=panic", "-c", "log_min_error_statement=panic", "-c", "log_error_verbosity=terse"})
}

func startPostgres(t testing.TB, serverOptions []string) *Postgres {
	t.Helper()
	isolatePostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	bin := postgresBin(t, ctx)
	root := socketDirectory(t)

	dataDir := filepath.Join(root, "data")
	// initdb persists the settings in postgresql.conf. pg_ctl can then restart
	// without interpreting PostgreSQL's literal $system and $libdir as shell variables.
	initArgs := []string{"-D", dataDir, "-U", "ductdelta_bootstrap", "--auth-local=trust", "--auth-host=reject", "-E", "UTF8", "--locale=C",
		"-c", "listen_addresses=", "-c", "unix_socket_directories=" + root, "-c", "unix_socket_permissions=0700"}
	if prefix := os.Getenv("PGVECTOR_PREFIX"); prefix != "" {
		initArgs = append(initArgs,
			"-c", "extension_control_path=$system:"+filepath.Join(prefix, "usr/share/postgresql/18"),
			"-c", "dynamic_library_path=$libdir:"+filepath.Join(prefix, "usr/lib/postgresql/18/lib"))
	}
	initArgs = append(initArgs, serverOptions...)
	if output, err := postgresCommand(ctx, bin, "initdb", initArgs...).CombinedOutput(); err != nil {
		t.Fatalf("init disposable PostgreSQL: %v\n%s", err, output)
	}

	cluster := postgresAt(bin, root, dataDir)
	cluster.start(t)

	admin := connectWhenReady(t, ctx, postgresDSN(root, "postgres", "ductdelta_bootstrap"), cluster.logPath)
	defer func() { _ = admin.Close(context.Background()) }()
	execSQL(t, ctx, admin, "CREATE ROLE ductdelta_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS")
	execSQL(t, ctx, admin, "CREATE ROLE ductdelta_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS")
	execSQL(t, ctx, admin, "CREATE DATABASE ductdelta OWNER ductdelta_owner")

	bootstrap, err := pgx.Connect(ctx, cluster.BootstrapDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = bootstrap.Close(context.Background()) }()
	if _, err := bootstrap.Exec(ctx, "CREATE EXTENSION vector"); err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "0A000" && !postgresRequired() {
			t.Skipf("install pgvector for PostgreSQL 18 (or set PGVECTOR_PREFIX): %v", err)
		}
		t.Fatalf("install pgvector in disposable PostgreSQL: %v", err)
	}
	return cluster
}

// Keep the caller's database routing and credentials out of the disposable
// postmaster and clients, including native PostgreSQL backup tools.
func isolatePostgres(t testing.TB) {
	t.Helper()
	for _, name := range []string{"PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGPASSFILE", "PGSERVICE", "PGSERVICEFILE", "PGOPTIONS", "PGTARGETSESSIONATTRS"} {
		if _, present := os.LookupEnv(name); present {
			// Setenv registers cleanup. PostgreSQL treats an empty PGPORT as invalid.
			t.Setenv(name, "")
			if err := os.Unsetenv(name); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func socketDirectory(t testing.TB) string {
	t.Helper()
	root, err := os.MkdirTemp("", "ddpg-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(root); err != nil {
			t.Errorf("remove disposable PostgreSQL cluster: %v", err)
		}
	})
	return root
}

func postgresDSN(root, database, role string) string {
	query := url.Values{"host": {root}, "port": {"5432"}, "sslmode": {"disable"}}
	// PostgreSQL connection URIs use %20 for a space and read a plus literally.
	rawQuery := strings.ReplaceAll(query.Encode(), "+", "%20")
	return (&url.URL{Scheme: "postgresql", Path: "/" + database, User: url.User(role), RawQuery: rawQuery}).String()
}

func postgresAt(bin, root, dataDir string) *Postgres {
	return &Postgres{
		binDir: bin, dataDir: dataDir, logPath: filepath.Join(root, "postgres.log"),
		OwnerDSN:     postgresDSN(root, "ductdelta", "ductdelta_owner"),
		AppDSN:       postgresDSN(root, "ductdelta", "ductdelta_app"),
		BootstrapDSN: postgresDSN(root, "ductdelta", "ductdelta_bootstrap"),
	}
}

func (cluster *Postgres) start(t testing.TB, options ...string) {
	t.Helper()
	logFile, err := os.Create(cluster.logPath)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = logFile.Close() }()
	// The cluster lives until test cleanup, independent of the setup context.
	cmd := postgresCommand(context.Background(), cluster.binDir, "postgres", append([]string{"-D", cluster.dataDir}, options...)...)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	if err := cmd.Start(); err != nil {
		t.Fatalf("start disposable PostgreSQL: %v", err)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	t.Cleanup(func() {
		stopCtx, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		if output, err := postgresCommand(stopCtx, cluster.binDir, "pg_ctl", "-D", cluster.dataDir, "-m", "fast", "-w", "stop").CombinedOutput(); err != nil {
			_ = cmd.Process.Kill()
			t.Errorf("stop disposable PostgreSQL: %v\n%s", err, output)
		}
		<-exited
	})
}

// RestartAfterCrash stops the disposable cluster without a checkpoint and
// starts it again using its original socket and data directory. PostgreSQL
// must recover the acknowledged transactions from WAL.
func (p *Postgres) RestartAfterCrash(t testing.TB) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	if output, err := postgresCommand(ctx, p.binDir, "pg_ctl", "-D", p.dataDir, "-m", "immediate", "-l", p.logPath, "-w", "restart").CombinedOutput(); err != nil {
		t.Fatalf("restart disposable PostgreSQL after crash: %v\n%s", err, output)
	}
}

func postgresBin(t testing.TB, ctx context.Context) string {
	t.Helper()
	bin := os.Getenv("PG_BINDIR")
	if bin == "" {
		output, err := exec.CommandContext(ctx, "pg_config", "--bindir").Output()
		if err == nil {
			bin = strings.TrimSpace(string(output))
		}
	}
	var err error
	if bin != "" {
		var output []byte
		output, err = postgresCommand(ctx, bin, "postgres", "--version").Output()
		if err == nil && strings.HasPrefix(string(output), "postgres (PostgreSQL) 18.") {
			return bin
		}
		if err == nil {
			err = errors.New(strings.TrimSpace(string(output)))
		}
	}
	if postgresRequired() || os.Getenv("PG_BINDIR") != "" {
		t.Fatalf("PostgreSQL 18 binaries required (set PG_BINDIR): %v", err)
	}
	t.Skip("PostgreSQL 18 binaries required (set PG_BINDIR)")
	return ""
}

func postgresRequired() bool {
	return os.Getenv("DUCTDELTA_REQUIRE_POSTGRES") == "1"
}

func postgresCommand(ctx context.Context, bin, name string, args ...string) *exec.Cmd {
	// #nosec G204 -- PG_BINDIR selects local PostgreSQL test binaries. No shell is used.
	return exec.CommandContext(ctx, filepath.Join(bin, name), args...)
}

func connectWhenReady(t testing.TB, ctx context.Context, dsn, logPath string) *pgx.Conn {
	t.Helper()
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		attempt, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
		conn, err := pgx.Connect(attempt, dsn)
		cancel()
		if err == nil {
			return conn
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			// #nosec G304 -- logPath is the private cluster's log.
			log, _ := os.ReadFile(logPath)
			t.Fatalf("connect to disposable PostgreSQL: %v\n%s", err, log)
		}
	}
}

func execSQL(t testing.TB, ctx context.Context, conn *pgx.Conn, query string) {
	t.Helper()
	if _, err := conn.Exec(ctx, query); err != nil {
		t.Fatalf("prepare disposable PostgreSQL: %v", err)
	}
}
