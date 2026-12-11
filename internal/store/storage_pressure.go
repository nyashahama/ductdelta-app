package store

import (
	"context"
	"fmt"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

var storagePercent = regexp.MustCompile(`^(100(\.0{1,2})?|(0|[1-9][0-9]?)(\.[0-9]{1,2})?)$`)

// RecordStorageUsage stores the last observation supplied by the volume provider.
func RecordStorageUsage(ctx context.Context, ownerDSN, usedPercent string, observed time.Time) error {
	if !storagePercent.MatchString(usedPercent) || observed.IsZero() || observed.After(time.Now()) {
		return fmt.Errorf("%w: use a measured percentage from 0 to 100 with up to two decimal places and a past observation time", domain.ErrValidation)
	}
	pool, err := openOwnerPool(ctx, ownerDSN)
	if err != nil {
		return err
	}
	defer pool.Close()
	row, err := pool.Exec(ctx, `INSERT INTO managed_storage_usage (used_percent, observed_at) VALUES ($1::text::numeric,$2)
		ON CONFLICT (singleton) DO UPDATE SET used_percent=EXCLUDED.used_percent, observed_at=EXCLUDED.observed_at
		WHERE managed_storage_usage.observed_at < EXCLUDED.observed_at OR
		(managed_storage_usage.observed_at = EXCLUDED.observed_at AND managed_storage_usage.used_percent = EXCLUDED.used_percent)`, usedPercent, observed)
	if err == nil && row.RowsAffected() == 0 {
		return fmt.Errorf("%w: a different or newer storage observation is already recorded", domain.ErrConflict)
	}
	return err
}

func checkIngestAdmission(ctx context.Context, db queryRower) error {
	var paused bool
	if err := db.QueryRow(ctx, "SELECT public.storage_ingest_paused()").Scan(&paused); err != nil {
		return err
	}
	if paused {
		return domain.ErrStoragePressure
	}
	return nil
}

func (s *LibraryStore) CheckIngestAdmission(ctx context.Context) error {
	return checkIngestAdmission(ctx, s.pool)
}

// StorageReading is the last recorded volume usage and how long ago it was measured.
type StorageReading struct {
	UsedPercent float64
	Age         time.Duration
}

// StorageObservation reports the last reading; ok is false before the first one.
func StorageObservation(ctx context.Context, pool *pgxpool.Pool) (StorageReading, bool, error) {
	var used, age *float64
	if err := pool.QueryRow(ctx, "SELECT used_percent, age_seconds FROM public.storage_usage_observation()").Scan(&used, &age); err != nil {
		return StorageReading{}, false, err
	}
	if used == nil || age == nil {
		return StorageReading{}, false, nil
	}
	return StorageReading{UsedPercent: *used, Age: time.Duration(*age * float64(time.Second))}, true, nil
}
