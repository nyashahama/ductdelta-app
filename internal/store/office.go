package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (f *Field) ListTechnicians(ctx context.Context, actor auth.Principal) ([]domain.TechnicianChoice, error) {
	var choices []domain.TechnicianChoice
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, "SELECT id,name,email::text FROM users WHERE active AND role='tech' ORDER BY name,email")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id pgtype.UUID
			var c domain.TechnicianChoice
			if err := rows.Scan(&id, &c.Name, &c.Email); err != nil {
				return err
			}
			c.ID = domain.UserID(id.Bytes)
			choices = append(choices, c)
		}
		return rows.Err()
	})
	return choices, err
}
