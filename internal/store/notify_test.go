package store_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestNotifyHubListensBeforeReturnAndRecovers(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	h, err := store.OpenNotifyHub(ctx, pg.AppDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	db, err := pgx.Connect(ctx, pg.BootstrapDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close(context.Background()) }()
	id, err := domain.ParseSessionID("0199e63c-09c5-7001-8000-000000000001")
	if err != nil {
		t.Fatal(err)
	}
	subCtx, leave := context.WithCancel(ctx)
	first, err := h.Subscribe(subCtx, id)
	if err != nil {
		t.Fatal(err)
	}
	second, err := h.Subscribe(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	ch := "session_" + strings.ReplaceAll(id.String(), "-", "")
	send := func(s string) {
		t.Helper()
		if _, err := db.Exec(ctx, "SELECT pg_notify($1,$2)", ch, s); err != nil {
			t.Fatal(err)
		}
	}
	read := func(c <-chan store.Notice) store.Notice {
		t.Helper()
		select {
		case n, ok := <-c:
			if !ok {
				t.Fatal("closed early")
			}
			return n
		case <-ctx.Done():
			t.Fatal("timed out waiting for notification")
			return store.Notice{}
		}
	}
	send(`{"type":"card","seq":7}`)
	for _, c := range []<-chan store.Notice{first, second} {
		if n := read(c); n.Payload != `{"type":"card","seq":7}` || n.Resync {
			t.Fatal(n)
		}
	}
	leave()
	select {
	case _, ok := <-first:
		if ok {
			t.Fatal("cancelled subscription remained open")
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	// The configured runtime connection is the sole LISTEN backend.
	var count int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM pg_stat_activity WHERE application_name='ductdelta-listen' AND datname=current_database()").Scan(&count); err != nil || count != 1 {
		t.Fatalf("listener count=%d err=%v", count, err)
	}
	var killed bool
	if err := db.QueryRow(ctx, "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='ductdelta-listen' AND datname=current_database()").Scan(&killed); err != nil || !killed {
		t.Fatalf("terminate listener: %v", err)
	}
	if n := read(second); !n.Resync {
		t.Fatalf("reconnect sent %+v", n)
	}
	send("after-reconnect")
	if n := read(second); n.Payload != "after-reconnect" {
		t.Fatal(n)
	}

	// A healthy subscriber acts as a barrier so the slow subscriber's buffer
	// is definitely full before we begin to drain it.
	fast, err := h.Subscribe(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	for i := range 40 {
		s := fmt.Sprint(i)
		send(s)
		if n := read(fast); n.Payload != s {
			t.Fatal(n)
		}
	}
	for {
		if n := read(second); n.Resync {
			break
		}
	}
}
