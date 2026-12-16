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
			ReportedFault: fieldText(input.ReportedFault), CreateFingerprint: hash, ExternalRef: fieldText(input.ExternalRef),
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
	err := withTenantSnapshot(ctx, f.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		arg := db.ListFieldJobsParams{
			Query: filter.Query, AssetFilter: pgUUID(filter.Asset), StatusFilter: string(filter.Status), ActiveOnly: filter.Active, JobView: string(filter.View),
			CursorPriority: filter.Before.Priority, CursorID: pgUUID(filter.Before.ID),
			CursorTime: pgtype.Timestamptz{Time: filter.Before.At, Valid: !filter.Before.At.IsZero()},
			PageSize:   int64(filter.Limit),
		}
		if filter.Mine || principal.Role == auth.Tech {
			arg.OwnerID = pgUUID(principal.UserID)
		}
		q := db.New(tx)
		rows, err := q.ListFieldJobs(ctx, arg)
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
		if filter.Details {
			links, err := loadJobLinks(ctx, q, items)
			if err != nil {
				return err
			}
			for i := range items {
				items[i].Details = links[items[i].ID]
			}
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
	err := withTenantSnapshot(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		job, err := q.GetFieldJob(ctx, pgUUID(id))
		if err != nil {
			return fieldNotFound(err)
		}
		if err := requireJobAccess(actor, job); err != nil {
			return err
		}
		result.JobRecord = fieldJob(job)
		links, err := loadJobLinks(ctx, q, []domain.JobRecord{result.JobRecord})
		if err != nil {
			return err
		}
		result.JobLinks = *links[id]
		return nil
	})
	return result, err
}

// loadJobLinks only receives jobs from the caller's already scoped result.
// There are at most 101 of them (one page plus its cursor sentinel).
func loadJobLinks(ctx context.Context, q *db.Queries, jobs []domain.JobRecord) (map[domain.JobID]*domain.JobLinks, error) {
	links := make(map[domain.JobID]*domain.JobLinks, len(jobs))
	if len(jobs) == 0 {
		return links, nil
	}
	jobIDs := make([]pgtype.UUID, 0, len(jobs))
	var assetIDs []pgtype.UUID
	byUnit := make(map[domain.AssetID][]*domain.JobLinks)
	for _, job := range jobs {
		item := &domain.JobLinks{FixRecordIDs: []domain.FixRecordID{}}
		links[job.ID] = item
		jobIDs = append(jobIDs, pgUUID(job.ID))
		if job.AssetID != nil {
			id := *job.AssetID
			if _, ok := byUnit[id]; !ok {
				assetIDs = append(assetIDs, pgUUID(id))
			}
			byUnit[id] = append(byUnit[id], item)
		}
	}
	if len(assetIDs) != 0 {
		rows, err := q.ListFieldAssets(ctx, db.ListFieldAssetsParams{
			SelectedIds: assetIDs, PageSize: int64(len(assetIDs)),
		})
		if err != nil {
			return nil, err
		}
		if len(rows) != len(assetIDs) {
			return nil, domain.ErrNotFound
		}
		for _, row := range rows {
			asset := fieldAsset(db.GetFieldAssetRow(row))
			for _, item := range byUnit[asset.ID] {
				item.Asset = &asset
			}
		}
	}
	assignees, err := q.FieldJobAssignees(ctx, jobIDs)
	if err != nil {
		return nil, err
	}
	for _, user := range assignees {
		links[domain.JobID(user.JobID.Bytes)].Assignee = &domain.JobAssignee{
			ID: domain.UserID(user.ID.Bytes), Name: user.Name, Active: user.Active,
		}
	}
	sessions, err := q.FieldJobSessionHeaders(ctx, jobIDs)
	if err != nil {
		return nil, err
	}
	for _, session := range sessions {
		job := domain.JobID(session.JobID.Bytes)
		links[job].Session = &domain.SessionHeader{
			ID: domain.SessionID(session.ID.Bytes), JobID: job, Status: domain.SessionStatus(session.Status),
			CreatedAt: session.CreatedAt.Time.UTC(), StepCount: session.StepCount,
		}
	}
	if len(sessions) > 0 {
		ended, err := q.FieldJobEndedDiagnoses(ctx, jobIDs)
		if err != nil {
			return nil, err
		}
		for _, visit := range ended {
			job := domain.JobID(visit.JobID.Bytes)
			links[job].EndedDiagnoses = append(links[job].EndedDiagnoses, domain.EndedDiagnosis{
				SafetyReported: visit.SafetyReported,
				ID:             domain.SessionID(visit.ID.Bytes), JobID: job, EndedAt: visit.EndedAt.Time.UTC(), Reason: visit.Reason,
			})
		}
	}
	fixes, err := q.FieldJobFixIDs(ctx, jobIDs)
	if err != nil {
		return nil, err
	}
	for _, fix := range fixes {
		item := links[domain.JobID(fix.JobID.Bytes)]
		id := domain.FixRecordID(fix.ID.Bytes)
		if item.FixRecordID == nil {
			item.FixRecordID = &id
		}
		item.FixRecordIDs = append(item.FixRecordIDs, id)
	}
	return links, nil
}
