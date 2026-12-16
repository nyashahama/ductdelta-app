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
	err := withTenantSnapshot(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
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
	err := withTenantSnapshot(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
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
		fixes, err = readConfirmedFixes(ctx, q, rows)
		return err
	})
	return fixes, err
}

func readConfirmedFix(ctx context.Context, q *db.Queries, row db.FixRecord) (domain.ConfirmedFix, error) {
	fixes, err := readConfirmedFixes(ctx, q, []db.FixRecord{row})
	if err != nil {
		return domain.ConfirmedFix{}, err
	}
	return fixes[0], nil
}

// readConfirmedFixes loads the details of a page of fixes in a fixed number of
// queries, whatever the page size.
func readConfirmedFixes(ctx context.Context, q *db.Queries, rows []db.FixRecord) ([]domain.ConfirmedFix, error) {
	fixes := make([]domain.ConfirmedFix, 0, len(rows))
	if len(rows) == 0 {
		return fixes, nil
	}
	ids := make([]pgtype.UUID, len(rows))
	assetIDs := make([]pgtype.UUID, 0, len(rows))
	for i, row := range rows {
		ids[i] = row.ID
		assetIDs = append(assetIDs, row.AssetID)
	}
	parts, err := q.ListFixPartsFor(ctx, ids)
	if err != nil {
		return nil, err
	}
	refrigerant, err := q.ListFixRefrigerantFor(ctx, ids)
	if err != nil {
		return nil, err
	}
	callbacks, err := q.ListFixCallbacksFor(ctx, ids)
	if err != nil {
		return nil, err
	}
	assetRows, err := q.FixAssetSummaries(ctx, assetIDs)
	if err != nil {
		return nil, err
	}
	assets := make(map[[16]byte]db.FixAssetSummariesRow, len(assetRows))
	for _, asset := range assetRows {
		assets[asset.ID.Bytes] = asset
	}
	contexts, err := q.FixReportContext(ctx, ids)
	if err != nil {
		return nil, err
	}
	byID := make(map[[16]byte]db.FixReportContextRow, len(contexts))
	for _, item := range contexts {
		byID[item.ID.Bytes] = item
	}
	units, err := q.FixUnitSystem(ctx, rows[0].TenantID)
	if err != nil {
		return nil, err
	}
	partsBy := map[[16]byte][]db.ListFixPartsForRow{}
	for _, part := range parts {
		partsBy[part.FixRecordID.Bytes] = append(partsBy[part.FixRecordID.Bytes], part)
	}
	refrigerantBy := map[[16]byte][]db.ListFixRefrigerantForRow{}
	for _, entry := range refrigerant {
		refrigerantBy[entry.FixRecordID.Bytes] = append(refrigerantBy[entry.FixRecordID.Bytes], entry)
	}
	callbacksBy := map[[16]byte][]db.ListFixCallbacksForRow{}
	for _, callback := range callbacks {
		callbacksBy[callback.FixRecordID.Bytes] = append(callbacksBy[callback.FixRecordID.Bytes], callback)
	}
	for _, row := range rows {
		fix := domain.ConfirmedFix{
			FixInput: domain.FixInput{
				ServiceResult: domain.ServiceResult(row.ServiceResult.String),
				ID:            domain.FixRecordID(row.ID.Bytes), Symptom: row.Symptom, RootCause: row.RootCause,
				Action: row.Action, Notes: nullableFieldText(row.Notes), FaultCodes: row.FaultCodes,
				AcceptedBrainConclusion: row.AcceptedBrainConclusion, PartsUsed: []domain.FixPart{}, Refrigerant: []domain.FixRefrigerant{},
			},
			JobID: domain.JobID(row.JobID.Bytes), SessionID: fieldID[domain.SessionID](row.SessionID), AssetID: domain.AssetID(row.AssetID.Bytes),
			ConfirmedBy: domain.UserID(row.ConfirmedBy.Bytes), ConfirmedAt: row.ConfirmedAt.Time.UTC(), EditableUntil: row.EditableUntil.Time.UTC(),
			ReviewedBy: fieldID[domain.UserID](row.ReviewedBy), ReviewedAt: nullableFieldTime(row.ReviewedAt),
			Outcome: domain.Outcome(row.Outcome), Version: int(row.Version), Callbacks: []domain.FixCallback{},
		}
		report := byID[row.ID.Bytes]
		fix.CurrentForJob = report.CurrentForJob
		if fix.ReviewedAt != nil {
			fix.TeamNote = report.TeamNote
		}
		if err := json.Unmarshal(row.BrainTopCauses, &fix.BrainTopCauses); err != nil {
			return nil, err
		}
		if row.OutcomeSource.Valid {
			source := domain.OutcomeSource(row.OutcomeSource.String)
			fix.OutcomeSource = &source
		}
		var logParts []domain.PartUsed
		for _, part := range partsBy[row.ID.Bytes] {
			fix.PartsUsed = append(fix.PartsUsed, domain.FixPart{
				PartNumber: part.PartNumber, Description: nullableFieldText(part.Description), Quantity: part.Quantity,
			})
			logParts = append(logParts, domain.PartUsed{PartNumber: part.PartNumber, Description: part.Description.String, Quantity: part.Quantity})
		}
		var logRefrigerant []domain.RefrigerantEntry
		for _, entry := range refrigerantBy[row.ID.Bytes] {
			fix.Refrigerant = append(fix.Refrigerant, domain.FixRefrigerant{
				Refrigerant: entry.Refrigerant, RecoveredLB: entry.RecoveredLb, ChargedLB: entry.ChargedLb,
			})
			logRefrigerant = append(logRefrigerant, domain.RefrigerantEntry{
				Refrigerant: entry.Refrigerant, RecoveredLB: entry.RecoveredLb, ChargedLB: entry.ChargedLb,
			})
		}
		for _, callback := range callbacksBy[row.ID.Bytes] {
			fix.Callbacks = append(fix.Callbacks, domain.FixCallback{
				LaterJobID: domain.JobID(callback.LaterJobID.Bytes), DaysAfter: callback.DaysAfter, Related: callback.Related,
				Rationale: callback.Rationale, DecidedBy: callback.DecidedBy,
			})
		}
		asset, ok := assets[row.AssetID.Bytes]
		if !ok {
			return nil, pgx.ErrNoRows
		}
		fix.FSMSummary = domain.FormatFSMSummary(
			domain.FixRecord{Symptom: row.Symptom, RootCause: row.RootCause, Action: row.Action, Notes: row.Notes.String, FaultCodes: row.FaultCodes, ServiceResult: fix.ServiceResult},
			domain.Asset{ManufacturerText: asset.ManufacturerText, ModelText: asset.ModelText, Serial: asset.Serial.String},
			logParts, logRefrigerant, domain.UnitSystem(units),
		)
		fixes = append(fixes, fix)
	}
	return fixes, nil
}
