package main

import (
	"context"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/email"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

type mailbox chan email.Body

func (m mailbox) Send(ctx context.Context, _ domain.EmailMessage, body email.Body) error {
	select {
	case m <- body:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestWorkerDeliversPreviouslyQueuedInviteAndSignInCode(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	const recipient = "admin@example.test"
	_, err := store.ProvisionTenant(ctx, pg.OwnerDSN, store.TenantSetup{Name: "Synthetic Cooling", TimeZone: "UTC", Units: "metric", Budget: "50", AdminName: "Test Admin", AdminEmail: recipient})
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{DatabaseURL: pg.AppDSN, BaseURL: "http://localhost:8080", DBMaxConns: 10, ShutdownTimeout: 5 * time.Second, AuthCodeSecret: []byte(strings.Repeat("x", 32))}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	queue, err := store.NewEmailQueue(pool)
	if err != nil {
		t.Fatal(err)
	}
	credentials, err := auth.NewCredentials(cfg.AuthCodeSecret)
	if err != nil {
		t.Fatal(err)
	}
	service := app.NewIdentity(store.NewIdentity(pool, queue), credentials)
	meta := auth.RequestMeta{IP: netip.MustParseAddr("127.0.0.1"), RequestID: "worker-recovery-test"}
	if err := service.RequestCode(ctx, recipient, meta); err != nil {
		t.Fatal(err)
	}
	// Both transactions are already committed before any worker exists.
	workerCtx, stop := context.WithCancel(ctx)
	defer stop()
	inbox := make(mailbox, 2)
	done := make(chan error, 1)
	go func() { done <- run(workerCtx, cfg, inbox) }()
	var code string
	var invited bool
	for range 2 {
		select {
		case m := <-inbox:
			if c, ok := strings.CutPrefix(m.Subject, "Your DuctDelta sign-in code: "); ok {
				code = c
			} else if strings.Contains(m.Subject, "Synthetic Cooling") {
				invited = true
			}
		case err := <-done:
			t.Fatalf("worker exited: %v", err)
		case <-ctx.Done():
			t.Fatal("worker did not deliver both messages")
		}
	}
	if !invited || len(code) != 6 {
		t.Fatal("incomplete mail delivery")
	}
	signin, err := service.VerifyCode(ctx, recipient, code, "mobile", meta)
	if err != nil || signin.Principal.Role != auth.Admin {
		t.Fatalf("redeem delivered code: %v", err)
	}
	stop()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
