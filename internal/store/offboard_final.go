package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

type TenantObjectPurger interface {
	DeleteTenantObjects(context.Context, domain.TenantID) error
}

// FinalizeTenantOffboarding checks and locks the owner record before removing
// objects. An object failure leaves the offboarding row for an operator retry.
func FinalizeTenantOffboarding(ctx context.Context, dsn string, tenant domain.TenantID, confirm string, objects TenantObjectPurger) error {
	if tenant.IsZero() || confirm == "" || objects == nil {
		return errors.New("tenant, confirmation and object storage are required")
	}
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return err
	}
	defer pool.Close()
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		row, err := q.AdminTenantLock(ctx, pgtype.UUID{Bytes: tenant, Valid: true})
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		if row.Name != confirm {
			return errors.New("confirmation must equal the tenant name")
		}
		if row.Status != "offboarding" {
			return errors.New("tenant must be marked offboarding first")
		}
		if err := objects.DeleteTenantObjects(ctx, tenant); err != nil {
			return fmt.Errorf("remove tenant objects: %w", err)
		}
		_, err = tx.Exec(ctx, "SELECT public.delete_tenant($1)", tenant.String())
		return err
	})
}
