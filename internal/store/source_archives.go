package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// ArchiveOriginals processes a bounded batch using a login granted archive-only access.
func ArchiveOriginals(ctx context.Context, dsn string, limit int,
	copyOriginal func(context.Context, domain.SourceArchive) (domain.SourceArchiveReceipt, error)) (int, error) {
	settings, err := pgxpool.ParseConfig(dsn)
	if err != nil || dsn == "" || settings.ConnConfig.User != "ductdelta_backup" {
		return 0, errors.New("ARCHIVE_DATABASE_URL must connect as ductdelta_backup")
	}
	if limit < 1 || limit > 100 {
		return 0, errors.New("archive batch size must be between 1 and 100")
	}
	settings.MaxConns, settings.MinConns, settings.MinIdleConns = 1, 0, 0
	settings.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		var valid bool
		err := conn.QueryRow(ctx, `SELECT current_user='ductdelta_backup' AND current_user=session_user
			AND NOT pg_has_role(current_user,'ductdelta_owner','MEMBER')
			AND NOT pg_has_role(current_user,'ductdelta_app','MEMBER')
			AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolbypassrls
			FROM pg_roles WHERE rolname=current_user`).Scan(&valid)
		if err == nil && !valid {
			return errors.New("archive operator must use the restricted ductdelta_backup login")
		}
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, settings)
	if err != nil {
		return 0, err
	}
	defer pool.Close()
	rows, err := pool.Query(ctx, `SELECT id::text,tenant_id::text,source_key,kind,content_type,bytes,sha256,requested_at,
		coalesce(prior_destination,'')
		FROM public.source_archives WHERE verified_at IS NULL AND requested_at>now()-interval '120 hours'
		ORDER BY attempted_at NULLS FIRST, requested_at,id LIMIT $1`, limit)
	if err != nil {
		return 0, err
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.SourceArchive, error) {
		var a domain.SourceArchive
		err := row.Scan(&a.ID, &a.Tenant, &a.Key, &a.Kind, &a.ContentType, &a.Bytes, &a.SHA256, &a.RequestedAt, &a.PriorDestination)
		return a, err
	})
	if err != nil {
		return 0, err
	}
	var verified int
	var failures error
	for _, item := range items {
		tag, err := pool.Exec(ctx, `UPDATE public.source_archives SET attempted_at=now()
			WHERE id=$1 AND verified_at IS NULL`, item.ID)
		if err != nil {
			return verified, errors.Join(failures, err)
		}
		if tag.RowsAffected() == 0 {
			continue
		}
		receipt, err := copyOriginal(ctx, item)
		if err == nil {
			var stored bool
			err = pool.QueryRow(ctx, `SELECT public.verify_source_archive($1,$2,$3,$4)`,
				item.ID, receipt.Destination, receipt.SHA256[:], receipt.Observed).Scan(&stored)
			if err == nil && !stored {
				err = errors.New("copy no longer matches an eligible archive request")
			}
		}
		if err != nil {
			failures = errors.Join(failures, fmt.Errorf("archive request %s: %w", item.ID, err))
			continue
		}
		verified++
	}
	return verified, failures
}
