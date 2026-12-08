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

type TenantSetup struct {
	Name, TimeZone, Units, Budget, AdminName, AdminEmail string
}

func ProvisionTenant(ctx context.Context, dsn string, in TenantSetup) (domain.TenantID, error) {
	var id domain.TenantID
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return id, err
	}
	defer pool.Close()
	queue, err := NewEmailQueue(pool)
	if err != nil {
		return id, err
	}
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		tenant, err := q.ProvisionTenant(ctx, db.ProvisionTenantParams{Name: in.Name, TimeZone: in.TimeZone, UnitSystem: in.Units, Budget: in.Budget})
		if err != nil {
			return err
		}
		id = domain.TenantID(tenant.Bytes)
		user, err := q.ProvisionFirstAdmin(ctx, db.ProvisionFirstAdminParams{TenantID: tenant, Name: in.AdminName, Email: in.AdminEmail})
		if err != nil {
			return err
		}
		if err := q.AuditTenantAdminAction(ctx, db.AuditTenantAdminActionParams{TenantID: tenant, Action: "tenant_provisioned"}); err != nil {
			return err
		}
		return queue.Insert(ctx, tx, domain.EmailMessage{IdempotencyKey: "user_invite/" + user.String(), Template: "user_invite", To: in.AdminEmail, Vars: map[string]string{"TenantName": in.Name, "Role": "admin"}})
	})
	if err != nil {
		return domain.TenantID{}, fmt.Errorf("provision tenant: %w", err)
	}
	return id, nil
}

func MarkOffboarding(ctx context.Context, dsn string, tenantID domain.TenantID, confirm, request string) error {
	if !offboardingRef.MatchString(request) {
		return fmt.Errorf("%w: provide the signed request's opaque reference", domain.ErrValidation)
	}
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return err
	}
	defer pool.Close()
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		id := pgtype.UUID{Bytes: tenantID, Valid: true}
		t, err := q.AdminTenantLock(ctx, id)
		if err != nil {
			return err
		}
		if t.Name != confirm {
			return errors.New("confirmation must equal the tenant name")
		}
		if _, err := tx.Exec(ctx, `INSERT INTO offboarding_receipts(tenant_id,request_ref) VALUES($1,$2)
			ON CONFLICT(tenant_id) DO NOTHING`, tenantID.String(), request); err != nil {
			return err
		}
		if _, err := openHandoff(ctx, tx, tenantID.String(), request); err != nil {
			return err
		}
		if t.Status == "offboarding" {
			return nil
		}
		if err := q.MarkTenantOffboarding(ctx, id); err != nil {
			return err
		}
		if err := q.RevokeTenantSessions(ctx, id); err != nil {
			return err
		}
		return q.AuditTenantAdminAction(ctx, db.AuditTenantAdminActionParams{TenantID: id, Action: "tenant_offboarding"})
	})
}

type CatalogueEntry struct {
	Manufacturer string `json:"manufacturer"`
	Family       string `json:"family"`
	Pattern      string `json:"model_pattern"`
	Kind         string `json:"kind"`
}

func SeedCatalogue(ctx context.Context, dsn string, entries []CatalogueEntry) error {
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return err
	}
	defer pool.Close()
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		for _, entry := range entries {
			if err := q.SeedManufacturer(ctx, entry.Manufacturer); err != nil {
				return err
			}
			if err := q.SeedEquipmentModel(ctx, db.SeedEquipmentModelParams{Manufacturer: entry.Manufacturer, Family: entry.Family, ModelPattern: entry.Pattern, Kind: entry.Kind}); err != nil {
				return err
			}
		}
		return nil
	})
}
