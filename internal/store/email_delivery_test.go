package store_test

import (
	"context"
	"crypto/sha256"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/email"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestEmailDeliveryClaimsAcrossProviderSwitch(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	ledger := store.NewEmailLedger(pool)
	fingerprint := sha256.Sum256([]byte("synthetic message"))
	reference := strings.Repeat("a", 64)
	var wg sync.WaitGroup
	claims := make(chan domain.EmailDeliveryClaim, 2)
	for range 2 {
		wg.Go(func() {
			claim, err := ledger.Claim(ctx, reference, fingerprint, [32]byte{}, "postmark", false)
			if err != nil {
				t.Error(err)
			}
			claims <- claim
		})
	}
	wg.Wait()
	close(claims)
	var active domain.EmailDeliveryClaim
	for claim := range claims {
		if claim.State == domain.EmailDispatch {
			if !active.Token.IsZero() {
				t.Fatal("two workers acquired a send claim")
			}
			active = claim
		}
	}
	if active.Token.IsZero() {
		t.Fatal("no worker acquired send claim")
	}
	if err := ledger.Finish(ctx, reference, active.Token, domain.EmailHeld, ""); err != nil {
		t.Fatal(err)
	}
	switched, err := ledger.Claim(ctx, reference, fingerprint, [32]byte{}, "ses", true)
	if err != nil || switched.State != domain.EmailHeld {
		t.Fatalf("switched provider reclaims ambiguous send: %+v, %v", switched, err)
	}
	other := sha256.Sum256([]byte("different synthetic message"))
	if _, err := ledger.Claim(ctx, reference, other, [32]byte{}, "ses", true); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("mail key payload drift = %v", err)
	}
}

type recordedMail struct {
	calls      int
	nextResult error
}

func (m *recordedMail) Send(_ context.Context, _ domain.EmailMessage, _ email.Body) error {
	m.calls++
	return m.nextResult
}

func TestEmailDeliveryHoldsUnknownAndRecoversDefiniteThrottle(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	ledger := store.NewEmailLedger(pool)
	msg := domain.EmailMessage{IdempotencyKey: "invite:fixture-1", To: "test@example.test", Template: "user_invite",
		Vars: map[string]string{"TenantName": "Example contractor", "Role": "tech"}}
	transport := &recordedMail{nextResult: email.ErrAmbiguousSend}
	delivery := &app.MailDelivery{BaseURL: "http://localhost", Sender: transport, Provider: "postmark", Ledger: ledger}
	if err := delivery.Deliver(ctx, msg, false); !errors.Is(err, app.ErrDeliveryHeld) {
		t.Fatalf("unknown send = %v", err)
	}
	delivery.Provider = "ses"
	transport.nextResult = nil
	if err := delivery.Deliver(ctx, msg, true); !errors.Is(err, app.ErrDeliveryHeld) || transport.calls != 1 {
		t.Fatalf("retried held message: %v, calls %d", err, transport.calls)
	}
	ref := email.DeliveryReference(msg.IdempotencyKey)
	if _, err := store.ConfirmEmailAcceptance(ctx, cluster.OwnerDSN, ref, "ses", "wrong-provider"); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("wrong provider reconciliation = %v", err)
	}
	receipt, err := store.ConfirmEmailAcceptance(ctx, cluster.OwnerDSN, ref, "postmark", "known-postmark-receipt")
	if err != nil || receipt.State != domain.EmailAccepted || receipt.ReconciledAt == nil || receipt.MessageID == nil || *receipt.MessageID != "known-postmark-receipt" {
		t.Fatalf("operator reconciliation = %+v, %v", receipt, err)
	}
	if err := delivery.Deliver(ctx, msg, true); err != nil || transport.calls != 1 {
		t.Fatalf("reconciled message resent: %v, calls %d", err, transport.calls)
	}

	msg.IdempotencyKey = "invite:fixture-2"
	transport.nextResult = email.ErrRetryableSend
	if err := delivery.Deliver(ctx, msg, false); !errors.Is(err, email.ErrRetryableSend) {
		t.Fatalf("definite throttle = %v", err)
	}
	transport.nextResult = nil
	if err := delivery.Deliver(ctx, msg, true); err != nil || transport.calls != 3 {
		t.Fatalf("explicit rejection did not permit retry: %v, calls %d", err, transport.calls)
	}
	if err := delivery.Deliver(ctx, msg, true); err != nil || transport.calls != 3 {
		t.Fatalf("accepted message resent: %v, calls %d", err, transport.calls)
	}

	msg.IdempotencyKey = "invite:fixture-3"
	delivery.Provider = "resend"
	transport.nextResult = email.ErrAmbiguousSend
	if err := delivery.Deliver(ctx, msg, false); !errors.Is(err, email.ErrAmbiguousSend) {
		t.Fatalf("Resend ambiguity = %v", err)
	}
	delivery.ProviderScope = sha256.Sum256([]byte("different synthetic Resend provider context"))
	if err := delivery.Deliver(ctx, msg, true); !errors.Is(err, app.ErrDeliveryHeld) || transport.calls != 4 {
		t.Fatalf("unknown Resend delivery crossed credential scope: %v, calls %d", err, transport.calls)
	}
}

func TestStaleSESClaimNeverCallsProviderAgain(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	ledger := store.NewEmailLedger(pool)
	ref := strings.Repeat("b", 64)
	body := sha256.Sum256([]byte("synthetic message"))
	pending, err := ledger.Claim(ctx, ref, body, [32]byte{}, "ses", false)
	if err != nil || pending.State != domain.EmailDispatch {
		t.Fatalf("first claim = %+v, %v", pending, err)
	}
	owner, err := pgx.Connect(ctx, cluster.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	if _, err := owner.Exec(ctx, `UPDATE email_deliveries SET updated_at=clock_timestamp()-interval '1 minute' WHERE reference=$1`, ref); err != nil {
		t.Fatal(err)
	}
	restart, err := ledger.Claim(ctx, ref, body, [32]byte{}, "ses", true)
	if err != nil || restart.State != domain.EmailHeld {
		t.Fatalf("crashed attempt was dispatched again: %+v, %v", restart, err)
	}
	if err := ledger.Finish(ctx, ref, pending.Token, domain.EmailAccepted, "old-receipt"); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("fenced worker was allowed to mutate state: %v", err)
	}
}

func TestResendThrottleDoesNotClearPriorUnknownSubmission(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	transport := &recordedMail{nextResult: email.ErrAmbiguousSend}
	deliver := &app.MailDelivery{BaseURL: "http://localhost", Sender: transport, Provider: "resend", Ledger: store.NewEmailLedger(pool)}
	message := domain.EmailMessage{IdempotencyKey: "invite:fixture-4", To: "test@example.test", Template: "user_invite",
		Vars: map[string]string{"TenantName": "Example contractor", "Role": "tech"}}
	if err := deliver.Deliver(ctx, message, false); !errors.Is(err, email.ErrAmbiguousSend) {
		t.Fatalf("first send = %v", err)
	}
	transport.nextResult = email.ErrRetryableSend
	if err := deliver.Deliver(ctx, message, true); !errors.Is(err, email.ErrRetryableSend) {
		t.Fatalf("throttled Resend retry = %v", err)
	}
	deliver.Provider = "postmark"
	if err := deliver.Deliver(ctx, message, true); !errors.Is(err, app.ErrDeliveryHeld) || transport.calls != 2 {
		t.Fatalf("throttle released an older ambiguous send: %v, calls %d", err, transport.calls)
	}
}
