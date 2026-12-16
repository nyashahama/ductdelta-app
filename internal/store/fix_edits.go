package store

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (f *Field) EditFix(ctx context.Context, actor auth.Principal, input domain.FixEdit, requestID string) (domain.ConfirmedFix, error) {
	return f.mutateFix(ctx, actor, input.ID, input.Version, input.Key, "patch_fix", input, false,
		func(tx pgx.Tx, q *db.Queries, row db.FixRecord, before domain.ConfirmedFix) (domain.ConfirmedFix, error) {
			if !canReviewFix(actor) && (row.ReviewedAt.Valid || !time.Now().Before(row.EditableUntil.Time)) {
				return domain.ConfirmedFix{}, domain.ErrForbidden
			}
			service, err := input.Patch.ResultAfter(before.FixInput)
			if err != nil {
				return domain.ConfirmedFix{}, err
			}
			reset := (before.ReviewedAt != nil || before.Outcome == domain.OutcomeHeld) && input.Patch.ChangesEvidence(before.FixInput)
			updated, err := patchFixRow(ctx, q, row, input.Patch, service, reset)
			if err != nil {
				return domain.ConfirmedFix{}, err
			}
			after, err := readConfirmedFix(ctx, q, updated)
			if err != nil {
				return domain.ConfirmedFix{}, err
			}
			detail := fixAuditChanges(before, after, input.Patch)
			if reset {
				detail["review_invalidated"] = true
				detail["previous_outcome"] = before.Outcome
			}
			err = recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, "fix_edited", "fix_record", row.ID, requestID, detail)
			return after, err
		})
}

func patchFixRow(ctx context.Context, q *db.Queries, row db.FixRecord, patch domain.FixPatch, service domain.ServiceResult, reset bool) (db.FixRecord, error) {
	var codes []string
	if patch.FaultCodes != nil {
		codes = append([]string{}, (*patch.FaultCodes)...)
	}
	updated, err := q.PatchConfirmedFix(ctx, db.PatchConfirmedFixParams{
		ID: row.ID, RootCause: fieldText(patch.RootCause), Action: fieldText(patch.Action),
		SetNotes: patch.Notes.Present, Notes: fieldText(patch.Notes.Value), FaultCodes: codes,
		ResetReview:   reset,
		ServiceResult: pgtype.Text{String: string(service), Valid: service != ""},
	})
	if err != nil {
		return row, err
	}
	if patch.PartsUsed != nil {
		if err := q.DeleteFixParts(ctx, row.ID); err != nil {
			return row, err
		}
		if err := putFixParts(ctx, q, row, *patch.PartsUsed); err != nil {
			return row, err
		}
	}
	if patch.Refrigerant != nil {
		if err := q.DeleteFixRefrigerant(ctx, row.ID); err != nil {
			return row, err
		}
		if err := putFixRefrigerant(ctx, q, row, *patch.Refrigerant); err != nil {
			return row, err
		}
	}
	return updated, nil
}

func fixAuditChanges(before, after domain.ConfirmedFix, patch domain.FixPatch) map[string]any {
	changes := map[string]any{}
	put := func(field string, old, newValue any) {
		changes[field] = map[string]any{"before": old, "after": newValue}
	}
	if patch.RootCause != nil {
		put("root_cause", before.RootCause, after.RootCause)
	}
	if patch.Action != nil {
		put("action", before.Action, after.Action)
	}
	if patch.Notes.Present {
		put("notes", before.Notes, after.Notes)
	}
	if before.ServiceResult != after.ServiceResult {
		put("service_result", before.ServiceResult, after.ServiceResult)
	}
	if patch.FaultCodes != nil {
		put("fault_codes", before.FaultCodes, after.FaultCodes)
	}
	if patch.PartsUsed != nil {
		put("parts_used", before.PartsUsed, after.PartsUsed)
	}
	if patch.Refrigerant != nil {
		put("refrigerant", before.Refrigerant, after.Refrigerant)
	}
	return changes
}

func (f *Field) ReviewFix(ctx context.Context, actor auth.Principal, input domain.FixReview, requestID string) (domain.ConfirmedFix, error) {
	return f.mutateFix(ctx, actor, input.ID, input.Version, input.Key, "review_fix", input, true,
		func(tx pgx.Tx, q *db.Queries, row db.FixRecord, before domain.ConfirmedFix) (domain.ConfirmedFix, error) {
			params := db.ReviewConfirmedFixParams{Reviewer: pgUUID(actor.UserID), ID: row.ID}
			detail := map[string]any{"note": input.Note}
			if input.OutcomeOverride != "" {
				current := domain.FixOutcome{Outcome: before.Outcome}
				if before.OutcomeSource != nil {
					current.Source = *before.OutcomeSource
				}
				updated, err := current.Override(input.OutcomeOverride)
				if err != nil {
					return domain.ConfirmedFix{}, err
				}
				params.Outcome = pgtype.Text{String: string(updated.Outcome), Valid: true}
				params.OutcomeSource = pgtype.Text{String: string(updated.Source), Valid: true}
				detail["outcome"] = map[string]any{"before": current, "after": updated}
			}
			updated, err := q.ReviewConfirmedFix(ctx, params)
			if err != nil {
				return domain.ConfirmedFix{}, err
			}
			teamNote := before.TeamNote
			if input.TeamNote != nil {
				teamNote = *input.TeamNote
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fix_reviews
				(tenant_id,fix_record_id,fix_version,reviewed_by,decision,note,team_note,minutes)
				VALUES($1,$2,$3,$4,nullif($5,''),$6,$7,$8)`,
				row.TenantID, row.ID, updated.Version, params.Reviewer, input.OutcomeOverride, input.Note, teamNote, input.Minutes); err != nil {
				return domain.ConfirmedFix{}, err
			}
			detail["fix_version"] = updated.Version
			if err := recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, "fix_reviewed", "fix_record", row.ID, requestID, detail); err != nil {
				return domain.ConfirmedFix{}, err
			}
			return readConfirmedFix(ctx, q, updated)
		})
}

type fixMutation func(pgx.Tx, *db.Queries, db.FixRecord, domain.ConfirmedFix) (domain.ConfirmedFix, error)

func (f *Field) mutateFix(ctx context.Context, actor auth.Principal, id domain.FixRecordID, version int, key domain.IdempotencyKey,
	operation string, input any, leadOnly bool, apply fixMutation) (domain.ConfirmedFix, error) {
	var result domain.ConfirmedFix
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		row, err := q.GetConfirmedFix(ctx, pgUUID(id))
		if err != nil {
			return fieldNotFound(err)
		}
		if err := authorizeFixMutation(actor, row, leadOnly); err != nil {
			return err
		}
		result, _, err = ReplayMutation(ctx, tx, actor, key, operation, input, func() (domain.ConfirmedFix, int, error) {
			locked, err := q.LockConfirmedFix(ctx, row.ID)
			if err != nil {
				return domain.ConfirmedFix{}, 0, fieldNotFound(err)
			}
			before, err := readConfirmedFix(ctx, q, locked)
			if err != nil {
				return domain.ConfirmedFix{}, 0, err
			}
			if before.Version != version {
				return domain.ConfirmedFix{}, 0, &domain.VersionMismatchError{Current: before}
			}
			out, err := apply(tx, q, locked, before)
			return out, http.StatusOK, err
		})
		return err
	})
	return result, err
}

func canReviewFix(actor auth.Principal) bool {
	return auth.Require(actor, auth.ReviewFixesAndReopenJobs, auth.Resource{TenantID: actor.TenantID}) == nil
}

func authorizeFixMutation(actor auth.Principal, row db.FixRecord, leadOnly bool) error {
	if canReviewFix(actor) {
		return nil
	}
	if leadOnly {
		return domain.ErrForbidden
	}
	return auth.Require(actor, auth.EditOwnFix, auth.Resource{
		TenantID: domain.TenantID(row.TenantID.Bytes), OwnerID: domain.UserID(row.ConfirmedBy.Bytes),
	})
}

func (f *Field) ReviewHistory(ctx context.Context, actor auth.Principal, id domain.FixRecordID) ([]domain.ReviewEntry, error) {
	if !canReviewFix(actor) {
		return nil, domain.ErrForbidden
	}
	var history []domain.ReviewEntry
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT r.fix_version,u.name,r.reviewed_at,coalesce(r.decision,''),r.note,r.team_note,r.minutes
			FROM fix_reviews r JOIN users u ON u.id=r.reviewed_by
			WHERE r.fix_record_id=$1 ORDER BY r.fix_version DESC LIMIT 50`, pgUUID(id))
		if err != nil {
			return err
		}
		history, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ReviewEntry, error) {
			var item domain.ReviewEntry
			err := row.Scan(&item.Version, &item.Reviewer, &item.At, &item.Decision, &item.Note, &item.TeamNote, &item.Minutes)
			return item, err
		})
		return err
	})
	return history, err
}
