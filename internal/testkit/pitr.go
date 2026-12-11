//go:build smoke

package testkit

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// WALBackup keeps one physical backup and its WAL outside the primary's lifetime.
type WALBackup struct {
	base    string
	archive string
}

func NewWALBackup(t testing.TB) *WALBackup {
	t.Helper()
	root := t.TempDir()
	b := &WALBackup{base: filepath.Join(root, "base"), archive: filepath.Join(root, "archive")}
	if err := os.Mkdir(b.archive, 0700); err != nil {
		t.Fatal(err)
	}
	return b
}

// StartPrimary enables PostgreSQL's basic_archive module in a fresh cluster.
func (b *WALBackup) StartPrimary(t testing.TB) *Postgres {
	t.Helper()
	return startPostgres(t, []string{"-c", "archive_mode=on", "-c", "archive_library=basic_archive", "-c", "basic_archive.archive_directory=" + b.archive})
}

func (b *WALBackup) TakeBase(t testing.TB, primary *Postgres) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	// Recovery has to obtain the WAL from the archive.
	if out, err := postgresCommand(ctx, primary.binDir, "pg_basebackup", "--dbname", primary.BootstrapDSN, "--pgdata", b.base, "--checkpoint=fast", "--wal-method=none").CombinedOutput(); err != nil {
		t.Fatalf("physical base backup: %v\n%s", err, out)
	}
}

// ArchiveCommits waits for the segment holding all acknowledged edits, including
// the later commit that lets PostgreSQL determine it has reached the target.
func (b *WALBackup) ArchiveCommits(t testing.TB, primary *Postgres) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, primary.BootstrapDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(context.Background()) }()
	var segment string
	if err := conn.QueryRow(ctx, "SELECT pg_walfile_name(pg_current_wal_insert_lsn())").Scan(&segment); err != nil {
		t.Fatal(err)
	}
	execSQL(t, ctx, conn, "SELECT pg_switch_wal()")
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		// basic_archive publishes the final segment name atomically.
		if _, err := os.Stat(filepath.Join(b.archive, segment)); err == nil {
			return
		} else if !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		select {
		case <-tick.C:
		case <-ctx.Done():
			t.Fatalf("waiting for archived WAL segment %s: %v", segment, ctx.Err())
		}
	}
}

// RestoreAt verifies the base files and WAL, then promotes the archived backup
// at the requested database timestamp on its own private Unix socket.
func (b *WALBackup) RestoreAt(t testing.TB, target time.Time) *Postgres {
	t.Helper()
	isolatePostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	bin := postgresBin(t, ctx)
	if out, err := postgresCommand(ctx, bin, "pg_verifybackup", "--exit-on-error", "--wal-directory", b.archive, b.base).CombinedOutput(); err != nil {
		t.Fatalf("verify backup and archived WAL: %v\n%s", err, out)
	}
	if err := os.WriteFile(filepath.Join(b.base, "recovery.signal"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	root := socketDirectory(t)
	cluster := postgresAt(bin, root, b.base)
	// PostgreSQL runs restore_command in the data directory. The sibling
	// archive has a fixed relative name, independent of the caller's TMPDIR.
	cluster.start(t, "-c", "unix_socket_directories="+root, "-c", "hot_standby=off", "-c", "archive_mode=off",
		"-c", "restore_command=cp ../archive/%f %p", "-c", "recovery_target_time="+target.UTC().Format("2006-01-02 15:04:05.000000-07:00"), "-c", "recovery_target_action=promote")
	conn := connectWhenReady(t, ctx, cluster.BootstrapDSN, cluster.logPath)
	defer func() { _ = conn.Close(context.Background()) }()
	var inRecovery bool
	if err := conn.QueryRow(ctx, "SELECT pg_is_in_recovery()").Scan(&inRecovery); err != nil || inRecovery {
		t.Fatalf("expected a promoted recovery instance: in_recovery=%t err=%v", inRecovery, err)
	}
	return cluster
}
