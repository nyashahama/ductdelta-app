package store_test

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

type countingDraftModel struct{ calls atomic.Int32 }

func (m *countingDraftModel) IdentifyNameplate(context.Context, string, []byte) (domain.NameplateFields, llm.TurnUsage, error) {
	return domain.NameplateFields{}, llm.TurnUsage{}, nil
}

func (m *countingDraftModel) DraftFieldFix(context.Context, string) (domain.FixDraft, llm.TurnUsage, error) {
	m.calls.Add(1)
	return domain.FixDraft{RootCause: "Synthetic cause", Action: "Synthetic repair", FaultCodes: []string{}, PartsUsed: []domain.FixPart{}}, llm.TurnUsage{Model: "synthetic", CostUSD: .002}, nil
}

// Opening the confirm-fix page again must not pay for another draft of the same evidence.
func TestFixDraftIsReusedUntilTheEvidenceChanges(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	first := seedServiceFixture(t, ctx, owner, "Draft cache")
	second := seedServiceFixture(t, ctx, owner, "Other draft cache")
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	model := &countingDraftModel{}
	assistant := app.NewFieldAssistant(nil, nil, model, store.NewModelBudget(pool))
	actor := func(f serviceFixture) (auth.Principal, domain.SessionID) {
		tenant, _ := domain.ParseTenantID(f.tenant)
		user, _ := domain.ParseUserID(f.user)
		session, _ := domain.ParseSessionID(f.session)
		return auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech}, session
	}
	state := domain.State{Status: domain.SessionActive, Symptom: &domain.Symptom{Text: "Synthetic noise"}}
	draft := func(f serviceFixture, s domain.State, wantCalls int32) {
		t.Helper()
		who, session := actor(f)
		got, err := assistant.Draft(ctx, who, session, s)
		if err != nil || got.RootCause != "Synthetic cause" || model.calls.Load() != wantCalls {
			t.Fatalf("draft = %+v, %v after %d model calls, want %d", got, err, model.calls.Load(), wantCalls)
		}
	}
	draft(first, state, 1)
	draft(first, state, 1)
	changed := state
	changed.Symptom = &domain.Symptom{Text: "Synthetic noise and a burning smell"}
	draft(first, changed, 2)
	draft(second, changed, 3)
}
