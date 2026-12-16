package store_test

import (
	"context"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestManualExcerptCannotInventAShorterPart(t *testing.T) {
	_, tenant, model, pg := searchFixture(t, 1)
	ctx := t.Context()
	owner, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	repo := store.NewSessions(pool)
	const first = "Référence. "
	for _, tc := range []struct {
		claim, rest string
		valid       bool
	}{
		{"Use part AX-80", "0 only for the newer series.", false},
		{"Use part AX-80.", "2 only for the newer series.", false},
		{"Use part AX-80", " only if the label agrees.", false},
		{"Use part AX-80.", " Read the next section.", true},
		{"Use part AX-80", "", true},
	} {
		prefix := first + strings.Repeat(" ", 8000-utf8.RuneCountInString(first+tc.claim))
		var raw string
		err := owner.QueryRow(ctx, `UPDATE pages SET text=$1 WHERE tenant_id=$2 AND document_id IN
			(SELECT document_id FROM document_models WHERE equipment_model_id=$3) RETURNING id::text`,
			prefix+tc.claim+tc.rest, tenant.String(), model.String()).Scan(&raw)
		if err != nil {
			t.Fatal(err)
		}
		id, err := domain.ParsePageID(raw)
		if err != nil {
			t.Fatal(err)
		}
		pages, err := repo.BrainPages(ctx, tenant, &model, []domain.PageID{id})
		if err != nil || len(pages) != 1 {
			t.Fatalf("pages = %d, %v", len(pages), err)
		}
		ref, meta := pages[0].Source()
		input := domain.StepCard{Kind: domain.StepConclude, Title: "Review cover", Instruction: "Check the record.",
			Citations:  []domain.Citation{{Source: ref.Source, ID: ref.ID, Claim: tc.claim}},
			Conclusion: &domain.Conclusion{Cause: "Cover", Action: "Use AX-80", Parts: []domain.SuggestedPart{{PartNumber: "AX-80"}}}}
		out, err := domain.ValidateCard(input, domain.ValidationContext{AllowedSources: map[domain.SourceRef]domain.SourceMeta{ref: meta}})
		if err != nil || out.Escalation == tc.valid || (out.Conclusion != nil) != tc.valid {
			t.Errorf("at character 8000, %q followed by %q: escalation=%v, err=%v", tc.claim, tc.rest, out.Escalation, err)
		}
		if !strings.HasPrefix(pages[0].Text, "Référence.") || utf8.RuneCountInString(pages[0].Text) > 8000 || (!tc.valid && strings.Contains(pages[0].Text, tc.claim)) {
			t.Errorf("tool output exposed incomplete text or lost earlier evidence for %q followed by %q", tc.claim, tc.rest)
		}
	}
}

func TestRepairExcerptsDoNotChangeTheWorkPerformed(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil || job.AssetID == nil {
		t.Fatal("missing unit", err)
	}
	fix, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
	_, _, err = f.app.CloseFix(ctx, f.tech, domain.FixClose{JobID: id, Fix: domain.FixInput{ID: fix, RootCause: "Test cause", Action: "Inspected cover."}}, "close")
	if err != nil {
		t.Fatal(err)
	}
	excerpt := func(limit int) string {
		const start = "Cover checked."
		const fragment = " Unit ran"
		return start + strings.Repeat(" ", limit-len(start+fragment)) + fragment + " briefly before failing."
	}
	runSQL(t, ctx, f.owner, `UPDATE fix_records SET outcome='held',outcome_source='lead',symptom=$2,root_cause=$3,action=$2 WHERE id=$1`,
		fix.String(), excerpt(1000), excerpt(500))
	found, err := f.sessions.BrainFixes(ctx, f.tech.TenantID, nil, *job.AssetID, "")
	if err != nil || len(found) != 1 {
		t.Fatalf("repair count = %d, %v", len(found), err)
	}
	jobs, err := f.sessions.BrainHistory(ctx, f.tech.TenantID, *job.AssetID)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("history count = %d, %v", len(jobs), err)
	}
	for _, text := range []string{found[0].Symptom, found[0].RootCause, found[0].Action, jobs[0].Symptom, jobs[0].RootCause, jobs[0].Action} {
		if strings.TrimSpace(text) != "Cover checked." {
			t.Errorf("incomplete repair in evidence: %q", strings.Join(strings.Fields(text), " "))
		}
	}
}
