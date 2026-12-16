package store

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

type Sessions struct{ pool *pgxpool.Pool }

func NewSessions(pool *pgxpool.Pool) *Sessions { return &Sessions{pool: pool} }

type StartSession struct {
	ID              domain.SessionID   `json:"id"`
	JobID           domain.JobID       `json:"job_id"`
	ExpectedAssetID *domain.AssetID    `json:"expected_asset_id,omitempty"`
	SymptomEventID  domain.EventID     `json:"symptom_event_id"`
	Symptom         string             `json:"symptom"`
	Source          string             `json:"source"`
	AudioKey        domain.UploadKey   `json:"audio_key,omitempty"`
	PhotoKeys       []domain.UploadKey `json:"photo_keys,omitempty"`
}

// SessionEquipment identifies the unit on the original diagnosis.
type SessionEquipment struct {
	ID               domain.AssetID `json:"id"`
	ManufacturerText string         `json:"manufacturer_text"`
	ModelText        string         `json:"model_text"`
	Serial           *string        `json:"serial,omitempty"`
}

type StoredSession struct {
	EquipmentAtStart  *SessionEquipment    `json:"equipment_at_start,omitempty"`
	ID                domain.SessionID     `json:"id"`
	JobID             domain.JobID         `json:"job_id"`
	Status            domain.SessionStatus `json:"status"`
	CreatedAt         time.Time            `json:"created_at"`
	StepCount         int                  `json:"step_count"`
	Events            []domain.Event       `json:"events"`
	State             domain.State         `json:"-"`
	Pending           bool                 `json:"-"`
	ReadOnly          bool                 `json:"-"`
	FollowUpAvailable bool                 `json:"-"`
}

type SessionChange struct {
	StoredSession
	Event   *domain.Event
	Lease   *domain.StepLease
	Created bool
}

type sessionRow struct {
	StoredSession
	owner    domain.UserID
	nextSeq  int64
	leaseSeq *int64
	attempt  *string
}

func getSessionRow(ctx context.Context, tx pgx.Tx, id domain.SessionID, write bool) (sessionRow, error) {
	lock := " FOR SHARE OF s"
	if write {
		lock = " FOR UPDATE OF s"
	}
	return selectSessionRow(ctx, tx, id, lock)
}

func selectSessionRow(ctx context.Context, tx pgx.Tx, id domain.SessionID, lock string) (sessionRow, error) {
	query := `SELECT s.job_id::text,s.status,s.created_at,s.next_seq,s.pending_step_for_seq,
	                 s.pending_step_attempt::text,coalesce(j.assigned_to,j.created_by)::text,
	                 j.assigned_to IS NOT NULL AND j.status IN ('open','in_progress')
	          FROM sessions s JOIN jobs j ON j.id=s.job_id WHERE s.id=$1` + lock
	var row sessionRow
	row.ID = id
	var job string
	var owner *string
	err := tx.QueryRow(ctx, query, id.String()).Scan(&job, &row.Status, &row.CreatedAt, &row.nextSeq,
		&row.leaseSeq, &row.attempt, &owner, &row.FollowUpAvailable)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, domain.ErrNotFound
	}
	if err != nil {
		return row, err
	}
	row.JobID, err = domain.ParseJobID(job)
	if err == nil && owner != nil {
		row.owner, err = domain.ParseUserID(*owner)
	}
	row.Pending = row.leaseSeq != nil
	return row, err
}

func sessionAccess(p auth.Principal, owner domain.UserID, write bool) error {
	resource := auth.Resource{TenantID: p.TenantID, OwnerID: owner}
	err := auth.Require(p, auth.UseOwnJobs, resource)
	if err != nil && !write {
		return auth.Require(p, auth.ViewTenantJobs, resource)
	}
	return err
}

func (s *Sessions) Get(ctx context.Context, p auth.Principal, id domain.SessionID) (StoredSession, error) {
	var result StoredSession
	if p.TenantID.IsZero() || p.UserID.IsZero() {
		return result, domain.ErrUnauthenticated
	}
	err := s.withSessionSnapshot(ctx, p.TenantID, func(tx pgx.Tx) error {
		row, err := selectSessionRow(ctx, tx, id, "")
		if err != nil {
			return err
		}
		if err := sessionAccess(p, row.owner, false); err != nil {
			return err
		}
		if err := row.load(ctx, tx); err != nil {
			return err
		}
		if row.Status == domain.SessionAbandoned {
			row.EquipmentAtStart, err = sessionEquipmentAtStart(ctx, tx, p.TenantID, id)
			if err != nil {
				return err
			}
		}
		result = row.StoredSession
		result.ReadOnly = row.owner != p.UserID
		return nil
	})
	return result, err
}

// A job can move to another unit after a diagnosis ends. Read only the
// identifying label frozen at session start, never the wider prompt context
// or a later reconstruction for a legacy session.
func sessionEquipmentAtStart(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, id domain.SessionID) (*SessionEquipment, error) {
	var equipment SessionEquipment
	var asset string
	err := tx.QueryRow(ctx, `
		SELECT asset_id::text, context #>> '{nameplate,manufacturer}',
		       context #>> '{nameplate,model}', context #>> '{nameplate,serial}'
		  FROM session_prompt_contexts
		 WHERE tenant_id=$1 AND session_id=$2 AND asset_id IS NOT NULL
		   AND context->>'source'='session_start'`, tenant.String(), id.String()).
		Scan(&asset, &equipment.ManufacturerText, &equipment.ModelText, &equipment.Serial)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	equipment.ID, err = domain.ParseAssetID(asset)
	if err != nil {
		return nil, err
	}
	return &equipment, nil
}

// Get and Replay use a consistent committed snapshot. A sync in progress
// can hold the session write lock while the technician still sees its last card.
func (s *Sessions) withSessionSnapshot(ctx context.Context, tenant domain.TenantID, read func(pgx.Tx) error) error {
	return pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := SetTenant(ctx, tx, tenant.String()); err != nil {
			return err
		}
		return read(tx)
	})
}

// CheckSymptomJob checks the assignment before sending an initial symptom to
// speech. It holds no lock through the provider call. Start checks again.
func (s *Sessions) CheckSymptomJob(ctx context.Context, p auth.Principal, id domain.JobID, asset domain.AssetID) error {
	if p.TenantID.IsZero() || p.UserID.IsZero() {
		return domain.ErrUnauthenticated
	}
	return s.withSessionSnapshot(ctx, p.TenantID, func(tx pgx.Tx) error {
		row, err := db.New(tx).GetFieldJob(ctx, pgUUID(id))
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		if err := sessionAccess(p, jobOwner(row), true); err != nil {
			return err
		}
		job := domain.Job{Status: domain.JobStatus(row.Status), AssetID: fieldID[domain.AssetID](row.AssetID)}
		if job.AssetID == nil || *job.AssetID != asset {
			return domain.ErrConflict
		}
		if _, err := job.StartSession(""); err != nil {
			return domain.ErrConflict
		}
		open, err := findOpenSession(ctx, tx, StartSession{JobID: id})
		if err != nil {
			return err
		}
		if !open.IsZero() {
			return domain.ErrConflict
		}
		return nil
	})
}

func (s *Sessions) Start(ctx context.Context, p auth.Principal, input StartSession) (SessionChange, error) {
	var result SessionChange
	if p.TenantID.IsZero() || p.UserID.IsZero() {
		return result, domain.ErrUnauthenticated
	}
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		var owner, asset *string
		var status domain.JobStatus
		err := tx.QueryRow(ctx, `SELECT coalesce(assigned_to,created_by)::text,asset_id::text,status
			FROM jobs WHERE id=$1 FOR UPDATE`, input.JobID.String()).Scan(&owner, &asset, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		var ownerID domain.UserID
		if owner != nil {
			ownerID, err = domain.ParseUserID(*owner)
			if err != nil {
				return err
			}
		}
		if err := sessionAccess(p, ownerID, true); err != nil {
			return err
		}
		symptom := domain.SymptomPayload{
			PayloadVersion: domain.PayloadVersion{V: 1},
			Text:           input.Symptom, Source: input.Source,
			AudioKey: input.AudioKey, PhotoKeys: append([]domain.UploadKey{}, input.PhotoKeys...),
		}
		event := domain.Event{ID: input.SymptomEventID, Actor: domain.ActorTech, ActorUserID: &p.UserID, Kind: domain.EventSymptom}
		event.Payload, err = json.Marshal(symptom)
		if err != nil {
			return err
		}

		existing, err := findOpenSession(ctx, tx, input)
		if err != nil {
			return err
		}
		// Resume the same request after a lost reply. A new request must
		// still target the equipment the technician reviewed on the phone.
		if expected := input.ExpectedAssetID; expected != nil && existing != input.ID && (asset == nil || *asset != expected.String()) {
			return domain.ErrConflict
		}
		if !existing.IsZero() {
			row, err := getSessionRow(ctx, tx, existing, true)
			if err != nil {
				return err
			}
			if row.JobID != input.JobID {
				return domain.ErrIdempotencyMismatch
			}
			if existing == input.ID {
				var same bool
				if err := tx.QueryRow(ctx, `SELECT payload=$2::jsonb AND ($3::uuid IS NULL OR id=$3)
				   FROM session_events WHERE session_id=$1 AND seq=1`, existing.String(), event.Payload, eventInputID(event.ID)).Scan(&same); err != nil {
					return err
				}
				if !same {
					return domain.ErrIdempotencyMismatch
				}
			}
			if err := row.load(ctx, tx); err != nil {
				return err
			}
			result.StoredSession = row.StoredSession
			return nil
		}

		j := domain.Job{Status: status}
		if asset != nil {
			parsed, err := domain.ParseAssetID(*asset)
			if err != nil {
				return err
			}
			j.AssetID = &parsed
		}
		j, err = j.StartSession("")
		if err != nil {
			return err
		}
		if event.ID.IsZero() {
			generated, err := uuid.NewV7()
			if err != nil {
				return err
			}
			event.ID = domain.EventID(generated)
		}
		if err := referenceUploads(ctx, tx, p.UserID, "photo", input.PhotoKeys); err != nil {
			return err
		}
		if input.AudioKey != "" {
			if err := referenceUploads(ctx, tx, p.UserID, "audio", []domain.UploadKey{input.AudioKey}); err != nil {
				return err
			}
		}

		tag, err := tx.Exec(ctx, "INSERT INTO sessions(id,tenant_id,job_id,started_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
			input.ID.String(), p.TenantID.String(), input.JobID.String(), p.UserID.String())
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return domain.ErrIdempotencyMismatch
		}
		if status != j.Status {
			if _, err := tx.Exec(ctx, "UPDATE jobs SET status=$2 WHERE id=$1", input.JobID.String(), j.Status); err != nil {
				return err
			}
		}
		row, err := getSessionRow(ctx, tx, input.ID, true)
		if err != nil {
			return err
		}
		result, err = appendEvent(ctx, tx, p.TenantID, row, event, true)
		return err
	})
	return result, err
}

func eventInputID(id domain.EventID) any {
	if id.IsZero() {
		return nil
	}
	return id.String()
}

func findOpenSession(ctx context.Context, tx pgx.Tx, input StartSession) (domain.SessionID, error) {
	var id string
	err := tx.QueryRow(ctx, `SELECT id::text FROM sessions WHERE id=$1 OR (job_id=$2 AND status IN ('active','concluded'))
	      ORDER BY (id=$1) DESC LIMIT 1`, input.ID.String(), input.JobID.String()).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.SessionID{}, nil
	}
	if err != nil {
		return domain.SessionID{}, err
	}
	return domain.ParseSessionID(id)
}

func loadSessionEvents(ctx context.Context, tx pgx.Tx, id domain.SessionID, after int64) ([]domain.Event, error) {
	// A partial stream still needs earlier safety reports for the field
	// projection. Replay removes all prefix rows before returning to the caller.
	rows, err := tx.Query(ctx, `SELECT id::text,seq,actor,actor_user_id::text,kind,payload,client_created_at,created_at
		FROM session_events WHERE session_id=$1 AND (seq>$2 OR kind IN ('skip','feedback')) ORDER BY seq`, id.String(), after)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := []domain.Event{}
	for rows.Next() {
		var event domain.Event
		var eventID string
		var userID *string
		if err := rows.Scan(&eventID, &event.Seq, &event.Actor, &userID, &event.Kind, &event.Payload, &event.ClientCreatedAt, &event.CreatedAt); err != nil {
			return nil, err
		}
		event.ID, err = domain.ParseEventID(eventID)
		if err != nil {
			return nil, err
		}
		if userID != nil {
			user, err := domain.ParseUserID(*userID)
			if err != nil {
				return nil, err
			}
			event.ActorUserID = &user
		}
		events = append(events, event)
	}
	return events, rows.Err()
}

func (r *sessionRow) load(ctx context.Context, tx pgx.Tx) error {
	var err error
	r.Events, err = loadSessionEvents(ctx, tx, r.ID, 0)
	if err != nil {
		return err
	}
	r.State, err = domain.Reduce(r.Events)
	if err != nil {
		return err
	}
	if r.Status == domain.SessionClosed {
		r.State.Status, r.State.Awaiting = r.Status, nil
	}
	r.StepCount = r.State.StepNumber
	return nil
}
