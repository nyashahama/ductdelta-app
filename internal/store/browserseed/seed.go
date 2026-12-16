//go:build browser

// Package browserseed supplies synthetic records to the browser tests only.
package browserseed

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

// Workspace adds the accounts, equipment and archive for one screen size.
func Workspace(ctx context.Context, pool *pgxpool.Pool, tenant domain.TenantID, adminEmail string) error {
	return store.WithTenantTx(ctx, pool, tenant.String(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO users(tenant_id,email,name,role) VALUES
			(current_tenant(),'tech-'||$1::text,'Avery','tech'),
			(current_tenant(),'other-'||$1::text,'Jordan','tech'),
			(current_tenant(),'lead-'||$1::text,'Lead','lead')`, adminEmail); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `WITH fixture_site AS (
			INSERT INTO sites (id,tenant_id,name) VALUES(uuidv7(),current_tenant(),'Synthetic shop') RETURNING id
		) INSERT INTO assets (id,tenant_id,site_id,manufacturer_text,model_text)
		  SELECT uuidv7(),current_tenant(),id,'Fixture','Bench' FROM fixture_site`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `WITH sample AS (
			SELECT uuidv7() AS id, tenant_id, id AS user_id FROM users WHERE role='admin'
		) INSERT INTO exports(id,tenant_id,requested_by,status,archive_key,archive_sha256,expires_at)
		  SELECT id,tenant_id,user_id,'ready','t/'||tenant_id||'/exports/'||id||'.tar.gz',
		    sha256('Synthetic browser archive'::bytea),now()+interval '7 days' FROM sample`)
		return err
	})
}

// Office attaches the dispatch reference and lead to the existing field fixture.
func Office(ctx context.Context, pool *pgxpool.Pool, tenant domain.TenantID, asset string) error {
	return store.WithTenantTx(ctx, pool, tenant.String(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO users(tenant_id,name,email,role)
			VALUES(current_tenant(),'Morgan Jacobs','morgan@example.test','lead')`); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE assets SET external_ref='AR-48-FIELD' WHERE id=$1`, asset)
		if err == nil && tag.RowsAffected() != 1 {
			return errors.New("missing asset for office handoff")
		}
		return err
	})
}

// SealedCode reads the latest undelivered test email from the local River queue.
func SealedCode(ctx context.Context, owner *pgx.Conn, email string) (string, error) {
	var sealed string
	err := owner.QueryRow(ctx, `SELECT args->'vars'->>'SealedCode' FROM river.river_job
		WHERE kind='send_email' AND args->>'template'='sign_in_code' AND args->>'to'=$1
		ORDER BY id DESC LIMIT 1`, email).Scan(&sealed)
	return sealed, err
}
