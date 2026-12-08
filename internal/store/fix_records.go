package store

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (f *Field) GetFix(ctx context.Context, actor auth.Principal, id domain.FixRecordID) (domain.ConfirmedFix, error) {
	var fix domain.ConfirmedFix
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		row, err := q.GetConfirmedFix(ctx, pgUUID(id))
		if err != nil {
			return fieldNotFound(err)
		}
		job, err := q.GetFieldJob(ctx, row.JobID)
		if err != nil {
			return fieldNotFound(err)
		}
		if domain.UserID(row.ConfirmedBy.Bytes) != actor.UserID {
			if err := requireJobAccess(actor, job); err != nil {
				return err
			}
		}
		fix, err = readConfirmedFix(ctx, q, row)
		return err
	})
	return fix, err
}

func (f *Field) ListFixes(ctx context.Context, actor auth.Principal, filter domain.FixFilter) ([]domain.ConfirmedFix, error) {
	fixes := []domain.ConfirmedFix{}
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		var reviewed pgtype.Bool
		if filter.Reviewed != nil {
			reviewed = pgtype.Bool{Bool: *filter.Reviewed, Valid: true}
		}
		rows, err := q.ListConfirmedFixes(ctx, db.ListConfirmedFixesParams{
			BeforeID: pgUUID(filter.Cursor), Reviewed: reviewed, FilterOutcome: string(filter.Outcome), PageSize: int64(filter.Limit),
		})
		if err != nil {
			return err
		}
		for _, row := range rows {
			fix, err := readConfirmedFix(ctx, q, row)
			if err != nil {
				return err
			}
			fixes = append(fixes, fix)
		}
		return nil
	})
	return fixes, err
}

func readConfirmedFix(ctx context.Context, q *db.Queries, row db.FixRecord) (domain.ConfirmedFix, error) {
	fix := domain.ConfirmedFix{
		FixInput: domain.FixInput{
			ID: domain.FixRecordID(row.ID.Bytes), Symptom: row.Symptom, RootCause: row.RootCause,
			Action: row.Action, Notes: nullableFieldText(row.Notes), FaultCodes: row.FaultCodes,
			AcceptedBrainConclusion: row.AcceptedBrainConclusion, PartsUsed: []domain.FixPart{}, Refrigerant: []domain.FixRefrigerant{},
		},
		JobID: domain.JobID(row.JobID.Bytes), SessionID: fieldID[domain.SessionID](row.SessionID), AssetID: domain.AssetID(row.AssetID.Bytes),
		ConfirmedBy: domain.UserID(row.ConfirmedBy.Bytes), ConfirmedAt: row.ConfirmedAt.Time.UTC(), EditableUntil: row.EditableUntil.Time.UTC(),
		ReviewedBy: fieldID[domain.UserID](row.ReviewedBy), ReviewedAt: nullableFieldTime(row.ReviewedAt),
		Outcome: domain.Outcome(row.Outcome), Version: int(row.Version), Callbacks: []domain.FixCallback{},
	}
	if err := json.Unmarshal(row.BrainTopCauses, &fix.BrainTopCauses); err != nil {
		return fix, err
	}
	if row.OutcomeSource.Valid {
		source := domain.OutcomeSource(row.OutcomeSource.String)
		fix.OutcomeSource = &source
	}
	parts, err := q.ListFixParts(ctx, row.ID)
	if err != nil {
		return fix, err
	}
	refrigerant, err := q.ListFixRefrigerant(ctx, row.ID)
	if err != nil {
		return fix, err
	}
	callbacks, err := q.ListFixCallbacks(ctx, row.ID)
	if err != nil {
		return fix, err
	}
	var logParts []domain.PartUsed
	for _, part := range parts {
		fix.PartsUsed = append(fix.PartsUsed, domain.FixPart{
			PartNumber: part.PartNumber, Description: nullableFieldText(part.Description), Quantity: part.Quantity,
		})
		logParts = append(logParts, domain.PartUsed{PartNumber: part.PartNumber, Description: part.Description.String, Quantity: part.Quantity})
	}
	var logRefrigerant []domain.RefrigerantEntry
	for _, entry := range refrigerant {
		fix.Refrigerant = append(fix.Refrigerant, domain.FixRefrigerant{
			Refrigerant: entry.Refrigerant, RecoveredLB: entry.RecoveredLb, ChargedLB: entry.ChargedLb,
		})
		logRefrigerant = append(logRefrigerant, domain.RefrigerantEntry{
			Refrigerant: entry.Refrigerant, RecoveredLB: entry.RecoveredLb, ChargedLB: entry.ChargedLb,
		})
	}
	for _, callback := range callbacks {
		fix.Callbacks = append(fix.Callbacks, domain.FixCallback{
			LaterJobID: domain.JobID(callback.LaterJobID.Bytes), DaysAfter: callback.DaysAfter, Related: callback.Related,
			Rationale: callback.Rationale, DecidedBy: callback.DecidedBy,
		})
	}
	asset, err := q.GetFieldAsset(ctx, row.AssetID)
	if err != nil {
		return fix, err
	}
	units, err := q.FixUnitSystem(ctx, row.TenantID)
	if err != nil {
		return fix, err
	}
	fix.FSMSummary = domain.FormatFSMSummary(
		domain.FixRecord{Symptom: row.Symptom, RootCause: row.RootCause, Action: row.Action, Notes: row.Notes.String, FaultCodes: row.FaultCodes},
		domain.Asset{ManufacturerText: asset.Asset.ManufacturerText, ModelText: asset.Asset.ModelText, Serial: asset.Asset.Serial.String},
		logParts, logRefrigerant, domain.UnitSystem(units),
	)
	return fix, nil
}
