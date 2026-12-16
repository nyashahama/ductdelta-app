package store

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type BrainPage struct {
	PageID        domain.PageID    `json:"page_id"`
	DocumentTitle string           `json:"document_title"`
	Number        int              `json:"number"`
	Kind          string           `json:"kind"`
	Text          string           `json:"text"`
	Warnings      []string         `json:"warnings"`
	ImageKey      domain.UploadKey `json:"-"`
}

func (p BrainPage) Source() (domain.SourceRef, domain.SourceMeta) {
	return domain.SourceRef{Source: domain.SourcePage, ID: p.PageID.String()}, domain.SourceMeta{
		Label: fmt.Sprintf("%s p.%d", p.DocumentTitle, p.Number), Text: p.Text, Warnings: p.Warnings,
	}
}

func (s *Sessions) BrainPages(ctx context.Context, tenant domain.TenantID, model *domain.EquipmentModelID, ids []domain.PageID) ([]BrainPage, error) {
	pages := []BrainPage{}
	if model == nil || len(ids) == 0 {
		return pages, nil
	}
	strings := make([]string, 0, len(ids))
	for _, id := range ids {
		strings = append(strings, id.String())
	}
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		const pageLimit = 8000
		rows, err := tx.Query(ctx, `SELECT p.id::text,d.id::text,d.title,p.number,p.kind,left(p.text,$3),p.warnings,p.image_key
			FROM unnest($1::text[]) WITH ORDINALITY AS selected(id,rank)
			JOIN pages p ON p.id=selected.id::uuid JOIN documents d ON d.id=p.document_id
			JOIN document_models dm ON dm.document_id=d.id AND dm.equipment_model_id=$2
			WHERE p.status='done' AND d.status IN ('ready','ready_with_gaps') ORDER BY selected.rank`, strings, model.String(), pageLimit+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var raw, document string
			var page BrainPage
			if err := rows.Scan(&raw, &document, &page.DocumentTitle, &page.Number, &page.Kind, &page.Text, &page.Warnings, &page.ImageKey); err != nil {
				return err
			}
			page.Text = domain.EvidenceExcerpt(page.Text, pageLimit)
			page.PageID, err = domain.ParsePageID(raw)
			if err != nil {
				return err
			}
			if string(page.ImageKey) != fmt.Sprintf("t/%s/pages/%s/%d.png", tenant, document, page.Number) {
				page.ImageKey = ""
			}
			pages = append(pages, page)
		}
		return rows.Err()
	})
	return pages, err
}

type BrainFix struct {
	ID          domain.FixRecordID `json:"id"`
	ConfirmedAt string             `json:"confirmed_at"`
	Symptom     string             `json:"symptom"`
	RootCause   string             `json:"root_cause"`
	Action      string             `json:"action"`
	Parts       json.RawMessage    `json:"parts"`
	Outcome     domain.Outcome     `json:"outcome"`
}

func (f BrainFix) Source() (domain.SourceRef, domain.SourceMeta) {
	return domain.SourceRef{Source: domain.SourceFixRecord, ID: f.ID.String()}, domain.SourceMeta{Label: "Fix " + f.ConfirmedAt, Text: f.RootCause + "\n" + f.Action + "\n" + f.Symptom}
}

// Check the latest repair before testing its outcome. Filtering first would
// resurrect an older held fix whenever its replacement was still pending.
const trustedRepair = `j.status='closed' AND j.asset_id=f.asset_id
	AND f.outcome='held' AND f.outcome_source='lead'
	AND f.id=(SELECT recent.id FROM fix_records recent
		WHERE recent.tenant_id=j.tenant_id AND recent.job_id=j.id
		ORDER BY recent.confirmed_at DESC,recent.id DESC LIMIT 1)`

const brainFixSelect = `SELECT f.id::text,to_char(f.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD'),
	left(f.symptom,1000+1),left(f.root_cause,500+1),left(f.action,1000+1),
	coalesce((SELECT jsonb_agg(jsonb_build_object('part_number',p.part_number,'description',p.description,'quantity',p.quantity)
	ORDER BY p.part_number,p.id) FROM parts_used p WHERE p.fix_record_id=f.id),'[]'::jsonb),f.outcome
	FROM fix_records f JOIN assets a ON a.id=f.asset_id
	JOIN jobs j ON j.id=f.job_id AND ` + trustedRepair

const repairUnitScope = `(($1::uuid IS NOT NULL AND a.equipment_model_id=$1) OR ($1 IS NULL AND a.id=$2))`

func repairModel(model *domain.EquipmentModelID) any {
	if model == nil {
		return nil
	}
	return model.String()
}

func (s *Sessions) BrainFixes(ctx context.Context, tenant domain.TenantID, model *domain.EquipmentModelID, asset domain.AssetID, query string) ([]BrainFix, error) {
	return s.readBrainFixes(ctx, tenant, brainFixSelect+" WHERE "+repairUnitScope+`
		AND (length($3::text)=0 OR to_tsvector('english', f.symptom||' '||f.root_cause||' '||f.action)
			@@ websearch_to_tsquery('english',$3))
		ORDER BY f.confirmed_at DESC,f.id LIMIT 10`, repairModel(model), asset.String(), query)
}

func (s *Sessions) BrainFixByIDsForUnit(ctx context.Context, tenant domain.TenantID, model *domain.EquipmentModelID, asset domain.AssetID, ids []domain.FixRecordID) ([]BrainFix, error) {
	if len(ids) == 0 {
		return []BrainFix{}, nil
	}
	strings := make([]string, 0, len(ids))
	for _, id := range ids {
		strings = append(strings, id.String())
	}
	return s.readBrainFixes(ctx, tenant, brainFixSelect+" WHERE "+repairUnitScope+" AND f.id=ANY($3::text[]::uuid[])", repairModel(model), asset.String(), strings)
}
func (s *Sessions) readBrainFixes(ctx context.Context, tenant domain.TenantID, query string, args ...any) ([]BrainFix, error) {
	fixes := []BrainFix{}
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var f BrainFix
			var id string
			if err := rows.Scan(&id, &f.ConfirmedAt, &f.Symptom, &f.RootCause, &f.Action, &f.Parts, &f.Outcome); err != nil {
				return err
			}
			f.Symptom = domain.EvidenceExcerpt(f.Symptom, 1000)
			f.RootCause = domain.EvidenceExcerpt(f.RootCause, 500)
			f.Action = domain.EvidenceExcerpt(f.Action, 1000)
			f.ID, err = domain.ParseFixRecordID(id)
			if err != nil {
				return err
			}
			fixes = append(fixes, f)
		}
		return rows.Err()
	})
	return fixes, err
}

type BrainJob struct {
	JobID         domain.JobID        `json:"job_id"`
	OpenedAt      string              `json:"opened_at"`
	Status        domain.JobStatus    `json:"status"`
	ReportedFault string              `json:"reported_fault"`
	Symptom       string              `json:"symptom,omitempty"`
	FixID         *domain.FixRecordID `json:"fix_id,omitempty"`
	RootCause     string              `json:"root_cause,omitempty"`
	Action        string              `json:"action,omitempty"`
	Outcome       domain.Outcome      `json:"outcome,omitempty"`
	ConfirmedAt   string              `json:"-"`
}

func (s *Sessions) BrainHistory(ctx context.Context, tenant domain.TenantID, asset domain.AssetID) ([]BrainJob, error) {
	jobs := []BrainJob{}
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT j.id::text,to_char(j.opened_at AT TIME ZONE 'UTC','YYYY-MM-DD'),
		j.status,left(coalesce(j.reported_fault,''),1000+1),f.id::text,left(coalesce(f.symptom,''),1000+1),left(coalesce(f.root_cause,''),500+1),
		left(coalesce(f.action,''),1000+1),coalesce(f.outcome,''),coalesce(to_char(f.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD'),'')
		FROM jobs j LEFT JOIN fix_records f ON f.job_id=j.id AND `+trustedRepair+`
		WHERE j.asset_id=$1 ORDER BY j.opened_at DESC,j.id LIMIT 15`, asset.String())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var job BrainJob
			var id string
			var fixID *string
			if err := rows.Scan(&id, &job.OpenedAt, &job.Status, &job.ReportedFault, &fixID, &job.Symptom, &job.RootCause, &job.Action, &job.Outcome, &job.ConfirmedAt); err != nil {
				return err
			}
			job.ReportedFault = domain.EvidenceExcerpt(job.ReportedFault, 1000)
			job.Symptom = domain.EvidenceExcerpt(job.Symptom, 1000)
			job.RootCause = domain.EvidenceExcerpt(job.RootCause, 500)
			job.Action = domain.EvidenceExcerpt(job.Action, 1000)
			job.JobID, err = domain.ParseJobID(id)
			if err != nil {
				return err
			}
			if fixID != nil {
				fix, err := domain.ParseFixRecordID(*fixID)
				if err != nil {
					return err
				}
				job.FixID = &fix
			}
			jobs = append(jobs, job)
		}
		return rows.Err()
	})
	return jobs, err
}
