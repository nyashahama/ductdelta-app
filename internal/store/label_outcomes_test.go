package store_test

import (
	"context"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestOutcomeLabellingWindowsAndLeadPriority(t *testing.T) {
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
	tenantRaw := uuidText(t, ctx, owner)
	tenant, _ := domain.ParseTenantID(tenantRaw)
	user := uuidText(t, ctx, owner)
	site := uuidText(t, ctx, owner)
	now := time.Date(2026, 12, 8, 0, 30, 0, 0, time.UTC)
	runSQL(t, ctx, owner, "INSERT INTO tenants (id,name,time_zone) VALUES ($1,'Synthetic','Australia/Sydney')", tenantRaw)
	runSQL(t, ctx, owner, "INSERT INTO users (id,tenant_id,email,name,role) VALUES($1,$2,'lead@example.test','Lead','lead')", user, tenantRaw)
	runSQL(t, ctx, owner, "INSERT INTO sites (id,tenant_id,name) VALUES($1,$2,'Synthetic site')", site, tenantRaw)
	repo := store.NewOutcomeLabels(pool)
	seed := func(age int) (domain.FixRecordID, string) {
		asset, job, fix := uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner)
		old := now.AddDate(0, 0, -age).Add(2 * time.Hour)
		runSQL(t, ctx, owner, "INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text) VALUES($1,$2,$3,'Synthetic','Demo')", asset, tenantRaw, site)
		runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,asset_id,created_by,opened_at) VALUES($1,$2,$3,$4,$5)", job, tenantRaw, asset, user, old.Add(-time.Hour))
		runSQL(t, ctx, owner, `INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,confirmed_at,editable_until)
			VALUES($1,$2,$3,$4,'No cooling','Loose panel','Documented inspection',$5,$6,$6)`, fix, tenantRaw, job, asset, user, old)
		id, _ := domain.ParseFixRecordID(fix)
		return id, asset
	}
	unobserved, _ := seed(95)
	outcome, err := repo.Finalize(ctx, tenant, unobserved, now)
	if err != nil || outcome != domain.OutcomeUnknown {
		t.Fatalf("without data = %s %v", outcome, err)
	}
	tooYoung, _ := seed(29)
	callback, asset := seed(30)
	raced, otherAsset := seed(45)
	at90, unrelatedAsset := seed(90)
	targets, err := repo.Due(ctx, now)
	// A recent same-tenant job also wakes the older unobserved outcome.
	if err != nil || len(targets) != 4 {
		t.Fatalf("due = %+v, %v", targets, err)
	}
	for _, target := range targets {
		if target.ID == tooYoung {
			t.Fatal("29-day-old fix selected")
		}
	}
	for _, candidate := range []struct {
		asset     string
		age, days int
		status    string
	}{
		{asset, 30, 8, "open"}, {asset, 30, 2, "cancelled"}, {otherAsset, 45, 10, "open"}, {unrelatedAsset, 90, 61, "open"},
	} {
		later := uuidText(t, ctx, owner)
		opened := now.AddDate(0, 0, -candidate.age+candidate.days)
		runSQL(t, ctx, owner, `INSERT INTO jobs(id,tenant_id,asset_id,created_by,opened_at,reported_fault,status,closed_at)
		VALUES($1,$2,$3,$4,$5,'Panel vibration',$6,CASE WHEN $6='cancelled' THEN $5::timestamptz ELSE NULL END)`, later, tenantRaw, candidate.asset, user, opened, candidate.status)
	}
	claim, err := repo.Claim(ctx, tenant, callback, now)
	if err != nil || claim == nil || claim.Input.DaysAfter <= 0 {
		t.Fatalf("claim=%+v %v", claim, err)
	}
	second, err := repo.Claim(ctx, tenant, callback, now)
	if err != nil || second != nil {
		t.Fatalf("concurrent claim=%+v %v", second, err)
	}
	if err := repo.Save(ctx, tenant, *claim, true, "Same panel vibration.", now); err != nil {
		t.Fatal(err)
	}
	outcome, err = repo.Finalize(ctx, tenant, callback, now)
	if err != nil || outcome != domain.OutcomeCallback {
		t.Fatalf("related callback = %s %v", outcome, err)
	}

	claim, err = repo.Claim(ctx, tenant, raced, now)
	if err != nil || claim == nil {
		t.Fatalf("race claim=%+v %v", claim, err)
	}
	runSQL(t, ctx, owner, "UPDATE fix_records SET outcome='held',outcome_source='lead' WHERE id=$1", raced.String())
	if err := repo.Save(ctx, tenant, *claim, true, "A late classifier result.", now); err != nil {
		t.Fatal(err)
	}
	outcome, err = repo.Finalize(ctx, tenant, raced, now)
	if err != nil || outcome != domain.OutcomeHeld {
		t.Fatalf("lead override lost: %s %v", outcome, err)
	}
	var source string
	if err := owner.QueryRow(ctx, "SELECT outcome_source FROM fix_records WHERE id=$1", raced.String()).Scan(&source); err != nil || source != "lead" {
		t.Fatalf("override source=%s %v", source, err)
	}

	outcome, err = repo.Finalize(ctx, tenant, at90, now)
	if err != nil || outcome != domain.OutcomePending {
		t.Fatalf("unclassified pair prematurely labelled: %s %v", outcome, err)
	}
	claim, err = repo.Claim(ctx, tenant, at90, now)
	if err != nil || claim == nil {
		t.Fatalf("unrelated claim = %+v, %v", claim, err)
	}
	if err := repo.Save(ctx, tenant, *claim, false, "A different fault.", now); err != nil {
		t.Fatal(err)
	}
	outcome, err = repo.Finalize(ctx, tenant, at90, now)
	if err != nil || outcome != domain.OutcomeHeld {
		t.Fatalf("data stream at day 90 = %s %v", outcome, err)
	}
	fresh, freshAsset := seed(40)
	runSQL(t, ctx, owner, `INSERT INTO jobs(id,tenant_id,asset_id,created_by,opened_at,reported_fault)
		VALUES(uuidv7(),$1,$2,$3,$4,'Same fault')`, tenantRaw, freshAsset, user, now.AddDate(0, 0, -10))
	classifier := brain.NewCallbackClassifier(relatedCallbacks{})
	if err := app.NewOutcomeLabeller(repo, classifier).RunAt(ctx, now); err != nil {
		t.Fatal(err)
	}
	outcome, err = repo.Finalize(ctx, tenant, fresh, now)
	if err != nil || outcome != domain.OutcomeCallback {
		t.Fatalf("application labeller = %q %v", outcome, err)
	}

}

type relatedCallbacks struct{}

func (relatedCallbacks) ClassifyCallback(context.Context, llm.CallbackInput) (llm.CallbackDecision, llm.TurnUsage, error) {
	return llm.CallbackDecision{Related: true, Rationale: "The subsequent job reports the same fault."},
		llm.TurnUsage{Model: "synthetic", InputTokens: 15, OutputTokens: 10, CostUSD: .001}, nil
}
