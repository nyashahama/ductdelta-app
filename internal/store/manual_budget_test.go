package store_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestManualBudgetReservesBeforeEachProviderCall(t *testing.T) {
	ctx := t.Context()
	db := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, db.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, db.OwnerDSN)
	raw := uuidText(t, ctx, owner)
	id, _ := domain.ParseTenantID(raw)
	runSQL(t, ctx, owner, `INSERT INTO tenants(id,name,llm_daily_budget_usd) VALUES ($1,'Synthetic tenant',0.75)`, raw)
	pool, err := store.OpenPool(ctx, db.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	repository := store.NewLibraryStore(pool, nil)
	started, released := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			close(started)
			select {
			case <-released:
			case <-r.Context().Done():
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"msg_synthetic","type":"message","role":"assistant","model":"claude-haiku-5-5","stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":20},"content":[{"type":"text","text":"{\"kind\":\"procedure\",\"warnings\":[]}"}]}`))
	}))
	defer provider.Close()
	a, err := llm.NewManualAnalyzer(provider.URL, "synthetic", provider.Client())
	if err != nil {
		t.Fatal(err)
	}
	before := func(ctx context.Context, purpose string, maximum float64) (func(context.Context, llm.TurnUsage) error, error) {
		return repository.ReserveManualModelCall(ctx, id, purpose, maximum)
	}
	run := func() error {
		_, err := a.Analyze(ctx, strings.Repeat("Synthetic line of manual text. ", 10), []byte("synthetic PNG"), before)
		return err
	}
	first := make(chan error, 1)
	go func() { first <- run() }()
	select {
	case <-started:
	case err := <-first:
		t.Fatalf("first request was not dispatched: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("first request did not reach the provider")
	}
	second := run()
	close(released)
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	if !errors.Is(second, domain.ErrModelBudgetExhausted) || calls.Load() != 1 {
		t.Fatalf("overlapping admission = %v, provider dispatches = %d", second, calls.Load())
	}
	if err := run(); err != nil {
		t.Fatalf("settlement did not release unused budget: %v", err)
	}
	var pending, settled int
	if err := owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM model_call_reservations),(SELECT count(*) FROM llm_calls WHERE purpose='classify_page')`).Scan(&pending, &settled); err != nil || pending != 0 || settled != 2 {
		t.Fatalf("budget rows: pending=%d, settled=%d, %v", pending, settled, err)
	}
}
