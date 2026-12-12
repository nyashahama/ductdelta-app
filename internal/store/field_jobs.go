package store

import (
	"bytes"
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (f *Field) CreateJob(ctx context.Context, principal auth.Principal, input domain.JobInput, _ string) (domain.JobRecord, bool, error) {
	hash, err := fieldFingerprint(input)
	if err != nil {
		return domain.JobRecord{}, false, err
	}
	var result domain.JobRecord
	var created bool
	err = WithTenantTx(ctx, f.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		row, err := q.GetFieldJob(ctx, pgUUID(input.ID))
		if err == nil {
			result, err = replayJobCreate(principal, row, hash)
			return err
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err := checkJobLinks(ctx, q, input.AssetID, input.AssignedTo); err != nil {
			return err
		}
		row, err = q.InsertFieldJob(ctx, db.InsertFieldJobParams{
			ID: pgUUID(input.ID), TenantID: pgUUID(principal.TenantID), AssetID: nullableFieldID(input.AssetID),
			AssignedTo: nullableFieldID(input.AssignedTo), CreatedBy: pgUUID(principal.UserID),
			ReportedFault: fieldText(input.ReportedFault), CreateFingerprint: hash,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			row, err = q.GetFieldJob(ctx, pgUUID(input.ID))
			if errors.Is(err, pgx.ErrNoRows) {
				return domain.ErrConflict
			}
			if err == nil {
				result, err = replayJobCreate(principal, row, hash)
			}
			return err
		}
		if err != nil {
			return err
		}
		result, created = fieldJob(row), true
		return nil
	})
	return result, created, err
}

func checkJobLinks(ctx context.Context, q *db.Queries, assetID *domain.AssetID, assignee *domain.UserID) error {
	if assetID != nil {
		exists, err := q.FieldAssetExists(ctx, pgUUID(*assetID))
		if err != nil {
			return err
		}
		if !exists {
			return domain.ErrNotFound
		}
	}
	if assignee != nil {
		exists, err := q.ActiveFieldAssignee(ctx, pgUUID(*assignee))
		if err != nil {
			return err
		}
		if !exists {
			return domain.ErrNotFound
		}
	}
	return nil
}

func replayJobCreate(principal auth.Principal, row db.Job, hash []byte) (domain.JobRecord, error) {
	if principal.UserID != domain.UserID(row.CreatedBy.Bytes) {
		return domain.JobRecord{}, domain.ErrConflict
	}
	if err := requireJobAccess(principal, row); err != nil {
		return domain.JobRecord{}, err
	}
	if !bytes.Equal(hash, row.CreateFingerprint) {
		return domain.JobRecord{}, domain.ErrIdempotencyMismatch
	}
	return fieldJob(row), nil
}

func (f *Field) GetJob(ctx context.Context, principal auth.Principal, id domain.JobID) (domain.JobRecord, error) {
	var job domain.JobRecord
	err := WithTenantTx(ctx, f.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		row, err := db.New(tx).GetFieldJob(ctx, pgUUID(id))
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		if err := requireJobAccess(principal, row); err != nil {
			return err
		}
		job = fieldJob(row)
		return nil
	})
	return job, err
}

func (f *Field) ListJobs(ctx context.Context, principal auth.Principal, filter domain.JobFilter) ([]domain.JobRecord, error) {
	items := []domain.JobRecord{}
	err := WithTenantTx(ctx, f.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		arg := db.ListFieldJobsParams{
			Query: filter.Query, AssetFilter: pgUUID(filter.Asset), StatusFilter: string(filter.Status), ActiveOnly: filter.Active,
			CursorPriority: filter.Before.Priority, CursorID: pgUUID(filter.Before.ID),
			CursorTime: pgtype.Timestamptz{Time: filter.Before.OpenedAt, Valid: !filter.Before.OpenedAt.IsZero()},
			PageSize:   int64(filter.Limit),
		}
		if filter.Mine || principal.Role == auth.Tech {
			arg.OwnerID = pgUUID(principal.UserID)
		}
		rows, err := db.New(tx).ListFieldJobs(ctx, arg)
		if err != nil {
			return err
		}
		for _, row := range rows {
			job := fieldJob(db.Job{
				ID: row.ID, AssetID: row.AssetID, AssignedTo: row.AssignedTo, ReportedFault: row.ReportedFault,
				Status: row.Status, ExternalRef: row.ExternalRef, OpenedAt: row.OpenedAt, ClosedAt: row.ClosedAt, Version: row.Version,
			})
			job.Priority = row.Priority
			items = append(items, job)
		}
		return nil
	})
	return items, err
}

func requireJobAccess(principal auth.Principal, row db.Job) error {
	resource := auth.Resource{TenantID: domain.TenantID(row.TenantID.Bytes), OwnerID: jobOwner(row)}
	if auth.Require(principal, auth.UseOwnJobs, resource) == nil || auth.Require(principal, auth.ViewTenantJobs, resource) == nil {
		return nil
	}
	return domain.ErrNotFound
}

func jobOwner(row db.Job) domain.UserID {
	if row.AssignedTo.Valid {
		return domain.UserID(row.AssignedTo.Bytes)
	}
	return domain.UserID(row.CreatedBy.Bytes)
}

func fieldJob(row db.Job) domain.JobRecord {
	return domain.JobRecord{
		ID: domain.JobID(row.ID.Bytes), AssetID: fieldID[domain.AssetID](row.AssetID),
		AssignedTo: fieldID[domain.UserID](row.AssignedTo), ReportedFault: nullableFieldText(row.ReportedFault),
		Status: domain.JobStatus(row.Status), ExternalRef: nullableFieldText(row.ExternalRef),
		OpenedAt: row.OpenedAt.Time.UTC(), ClosedAt: nullableFieldTime(row.ClosedAt), Version: int(row.Version),
	}
}

func (f *Field) GetJobDetail(ctx context.Context, actor auth.Principal, id domain.JobID) (domain.JobDetail, error) {
	var result domain.JobDetail
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		job, err := q.GetFieldJob(ctx, pgUUID(id))
		if err != nil {
			return fieldNotFound(err)
		}
		if err := requireJobAccess(actor, job); err != nil {
			return err
		}
		result.JobRecord = fieldJob(job)
		if job.AssetID.Valid {
			asset, err := q.GetFieldAsset(ctx, job.AssetID)
			if err != nil {
				return err
			}
			detail := fieldAsset(asset)
			result.Asset = &detail
		}
		session, err := q.FieldJobSessionHeader(ctx, job.ID)
		if err == nil {
			result.Session = &domain.SessionHeader{
				ID: domain.SessionID(session.ID.Bytes), JobID: id, Status: domain.SessionStatus(session.Status),
				CreatedAt: session.CreatedAt.Time.UTC(), StepCount: session.StepCount,
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		fixes, err := q.FieldJobFixIDs(ctx, job.ID)
		if err != nil {
			return err
		}
		result.FixRecordIDs = make([]domain.FixRecordID, 0, len(fixes))
		for _, id := range fixes {
			result.FixRecordIDs = append(result.FixRecordIDs, domain.FixRecordID(id.Bytes))
		}
		if len(result.FixRecordIDs) > 0 {
			result.FixRecordID = &result.FixRecordIDs[0]
		}
		return nil
	})
	return result, err
}
