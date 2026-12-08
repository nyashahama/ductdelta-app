package store_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestReplayMutationSurvivesRollbackAndConcurrentRetry(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	id, err := store.ProvisionTenant(ctx, pg.OwnerDSN, store.TenantSetup{Name: "Replay", AdminName: "Admin", AdminEmail: "admin@example.test", Units: "metric", TimeZone: "UTC", Budget: "0"})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 5)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	user := auth.Principal{TenantID: id, UserID: domain.UserID(uuid.New()), Role: auth.Lead}
	key := domain.IdempotencyKey(uuid.Must(uuid.NewV7()))
	var count atomic.Int32
	write := func(actor auth.Principal, target string, rollback bool) (status int, err error) {
		err = store.WithTenantTx(ctx, pool, id.String(), func(tx pgx.Tx) error {
			body, s, err := store.ReplayMutation(ctx, tx, actor, key, "close_job", target, func() (string, int, error) { count.Add(1); return "committed", 201, nil })
			status = s
			if err != nil {
				return err
			}
			if body != "committed" {
				t.Errorf("response: %s", body)
			}
			if rollback {
				return context.Canceled
			}
			return nil
		})
		return
	}
	if _, err := write(user, "job-a", true); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	var g sync.WaitGroup
	for range 3 {
		g.Go(func() {
			if s, err := write(user, "job-a", false); s != 201 || err != nil {
				t.Errorf("%d %v", s, err)
			}
		})
	}
	g.Wait()
	if count.Load() != 2 {
		t.Fatalf("applied %d times incl. one rollback", count.Load())
	}
	if _, err := write(user, "job-b", false); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatal(err)
	}
	other := user
	other.UserID = domain.UserID(uuid.New())
	if _, err := write(other, "job-a", false); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatal(err)
	}
}
