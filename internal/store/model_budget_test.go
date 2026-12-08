package store_test

import (
	"errors"
	"sync"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestModelReservationsSerializeAcrossConnections(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	raw := uuidText(t, ctx, owner)
	tenant, _ := domain.ParseTenantID(raw)
	runSQL(t, ctx, owner, "INSERT INTO tenants(id,name,llm_daily_budget_usd) VALUES($1,'Budget proof',1)", raw)
	budget := store.NewModelBudget(pool)
	type result struct {
		r   store.CallReservation
		err error
	}
	results := make(chan result, 2)
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() { r, err := budget.Reserve(ctx, tenant, nil, "label_outcome", 1.0); results <- result{r, err} })
	}
	wg.Wait()
	close(results)
	var winner store.CallReservation
	var denied int
	for got := range results {
		if errors.Is(got.err, store.ErrBrainBudget) {
			denied++
			continue
		}
		if got.err != nil {
			t.Fatal(got.err)
		}
		winner = got.r
	}
	if denied != 1 || winner.ID.IsZero() {
		t.Fatalf("denied=%d winner=%+v", denied, winner)
	}
	warnings := func(want int) {
		t.Helper()
		var got int
		if err := owner.QueryRow(ctx, "SELECT count(*) FROM audit_log WHERE tenant_id=$1 AND action='model_budget_alert' AND subject_id=$1 AND detail->>'budget_day'=((now() AT TIME ZONE (SELECT time_zone FROM tenants WHERE id=$1))::date)::text", raw).Scan(&got); err != nil || got != want {
			t.Fatalf("daily spend warnings=%d want=%d err=%v", got, want, err)
		}
	}
	warnings(0)
	if _, err := budget.Settle(ctx, winner, llm.TurnUsage{Model: "synthetic", CostUSD: .80}); err != nil {
		t.Fatal(err)
	}
	if _, err := budget.Settle(ctx, winner, llm.TurnUsage{Model: "synthetic", CostUSD: .80}); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("duplicate settlement = %v", err)
	}
	if _, err := budget.Reserve(ctx, tenant, nil, "label_outcome", .71); !errors.Is(err, store.ErrBrainBudget) {
		t.Fatalf("released extra spend = %v", err)
	}
	warnings(1)
	next, err := budget.Reserve(ctx, tenant, nil, "label_outcome", .70)
	if err != nil {
		t.Fatalf("balance was not reusable after settlement: %v", err)
	}
	if _, err := budget.Settle(ctx, next, llm.TurnUsage{Model: "synthetic", CostUSD: .05}); err != nil {
		t.Fatal(err)
	}
	warnings(1)
}
