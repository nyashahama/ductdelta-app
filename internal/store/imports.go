package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (s *TenantData) StartImport(ctx context.Context, job domain.ImportJob) (domain.ImportRecord, domain.ImportProgress, UploadSlot, string, error) {
	var record domain.ImportRecord
	var progress domain.ImportProgress
	var slot UploadSlot
	var zone string
	err := WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		if err := checkIngestAdmission(ctx, tx); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE imports SET status='running',rows_total=0,rows_created=0,rows_updated=0,rows_rejected=0
			WHERE id=$1 AND status='queued'`, job.ImportID.String())
		if err != nil {
			return err
		}
		record, err = importRecord(tx.QueryRow(ctx, "SELECT "+importCols+" FROM imports WHERE id=$1", job.ImportID.String()))
		if err != nil || record.Status != "running" {
			return err
		}
		if record.Kind == "assets" && record.Mode == "dry_run" {
			// A partial legacy preview has no serial projection. Rebuild it from row one.
			reset, err := tx.Exec(ctx, `UPDATE imports SET asset_preview_rows=0,rows_processed=0,
				rows_without_serial=NULL,missing_serial_rows=NULL,
				rows_total=0,rows_created=0,rows_updated=0,rows_rejected=0
				WHERE id=$1 AND status='running' AND asset_preview_rows IS NULL`, job.ImportID.String())
			if err != nil {
				return err
			}
			if reset.RowsAffected() != 0 {
				if _, err := tx.Exec(ctx, `DELETE FROM import_rejections WHERE import_id=$1`, job.ImportID.String()); err != nil {
					return err
				}
			}
		}
		return tx.QueryRow(ctx, `SELECT i.rows_processed,COALESCE(i.rows_created,0),COALESCE(i.rows_updated,0),COALESCE(i.rows_rejected,0),
			u.key,u.content_type,u.bytes,t.time_zone FROM imports i JOIN uploads u ON u.key=i.file_key
			JOIN tenants t ON t.id=i.tenant_id WHERE i.id=$1 AND u.purged_at IS NULL`, job.ImportID.String()).
			Scan(&progress.Processed, &progress.Created, &progress.Updated, &progress.Rejected, &slot.Key, &slot.ContentType, &slot.Bytes, &zone)
	})
	return record, progress, slot, zone, err
}

// ConfirmImportSource pins the first dry-run download before any batch commits.
// Older workers also verify the checksum on the upload itself before each attempt.
func (s *TenantData) ConfirmImportSource(ctx context.Context, job domain.ImportJob, digest []byte) error {
	return WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		var key string
		err := tx.QueryRow(ctx, `UPDATE imports SET source_sha256=$2
			WHERE id=$1 AND status='running' AND (source_sha256=$2 OR
				(source_sha256 IS NULL AND mode='dry_run' AND rows_processed=0))
			RETURNING file_key`, job.ImportID.String(), digest).Scan(&key)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUploadDigestMismatch
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE uploads SET sha256=$2
			WHERE key=$1 AND kind='import' AND purged_at IS NULL AND (sha256 IS NULL OR sha256=$2)`, key, digest)
		if err == nil && tag.RowsAffected() != 1 {
			return ErrUploadDigestMismatch
		}
		return err
	})
}

func (s *TenantData) ImportBatch(ctx context.Context, job domain.ImportJob, record domain.ImportRecord, batch []domain.ImportRow, expected int) error {
	return WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		var status string
		var processed int
		if err := tx.QueryRow(ctx, `SELECT status,rows_processed FROM imports WHERE id=$1 FOR UPDATE`, job.ImportID.String()).Scan(&status, &processed); err != nil {
			return libraryError(err)
		}
		if status != "running" || processed != expected {
			return domain.ErrConflict
		}
		if err := lockLibraryKey(ctx, tx, job.TenantID.String(), "import", "batch"); err != nil {
			return err
		}
		var created, updated, rejected int
		var missingSerial []int
		for _, row := range batch {
			if row.Error == "" {
				var change string
				err := pgx.BeginFunc(ctx, tx, func(rowTx pgx.Tx) error {
					var err error
					change, err = s.importRow(ctx, rowTx, job.TenantID, record, row)
					return err
				})
				if err != nil {
					var problem importRowProblem
					if errors.As(err, &problem) {
						row.Error = string(problem)
					} else if dbError, ok := errors.AsType[*pgconn.PgError](err); ok && dbError.Code == "23505" {
						row.Error = "This row conflicts with an existing record."
					} else {
						return err
					}
				}
				if change == "created" {
					created++
				}
				if change == "updated" {
					updated++
				}
				if err == nil && change != "" && record.Kind == "assets" && row.Serial == "" {
					missingSerial = append(missingSerial, row.Number)
				}
			}
			if row.Error != "" {
				rejected++
				if _, err := tx.Exec(ctx, `INSERT INTO import_rejections(tenant_id,import_id,row_number,fields,reason)
					VALUES($1,$2,$3,$4,$5)`, job.TenantID.String(), job.ImportID.String(), row.Number, row.Fields, row.Error); err != nil {
					return err
				}
			}
		}
		// Record warnings with the batch. A resumed older import without a
		// complete count must not present a partial result as a full check.
		_, err := tx.Exec(ctx, `UPDATE imports SET rows_processed=rows_processed+$2,rows_total=rows_total+$2,
			rows_created=rows_created+$3,rows_updated=rows_updated+$4,rows_rejected=rows_rejected+$5,
			rows_without_serial=CASE WHEN kind='assets' AND (rows_processed=0 OR rows_without_serial IS NOT NULL)
				THEN COALESCE(rows_without_serial,0)+$6 END,
			missing_serial_rows=CASE WHEN kind='assets' AND (rows_processed=0 OR rows_without_serial IS NOT NULL)
				THEN (missing_serial_rows || $7::integer[])[1:8] END,
			asset_preview_rows=asset_preview_rows+$2
			WHERE id=$1`, job.ImportID.String(), len(batch), created, updated, rejected, len(missingSerial), missingSerial)
		return err
	})
}

type importRowProblem string

func (e importRowProblem) Error() string { return string(e) }

func (s *TenantData) importRow(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, record domain.ImportRecord, row domain.ImportRow) (string, error) {
	switch record.Kind {
	case "sites":
		return importSite(ctx, tx, tenant, row, record.Mode == "apply")
	case "assets":
		if record.Mode == "apply" {
			return importAsset(ctx, tx, tenant, row, nil)
		}
		id := record.ID.String()
		return importAsset(ctx, tx, tenant, row, &id)
	case "jobs":
		return importJobRow(ctx, tx, tenant, row, record.Mode == "apply")
	default:
		return "", fmt.Errorf("unknown import kind")
	}
}

func importSite(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, row domain.ImportRow, apply bool) (string, error) {
	var id string
	var changed bool
	err := tx.QueryRow(ctx, `SELECT id::text,(name,address) IS DISTINCT FROM ($2::text,$3::text) FROM sites WHERE external_ref=$1 FOR UPDATE`, row.ExternalRef, row.Name, optionalString(row.Address)).Scan(&id, &changed)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if apply {
			_, err = tx.Exec(ctx, `INSERT INTO sites(id,tenant_id,name,address,external_ref) VALUES(uuidv7(),$1,$2,$3,$4)`, tenant.String(), row.Name, optionalString(row.Address), row.ExternalRef)
			if err != nil {
				return "", err
			}
		}
		return "created", nil
	case err != nil:
		return "", err
	case !changed:
		return "", nil
	}
	if apply {
		if _, err := tx.Exec(ctx, `UPDATE sites SET name=$2,address=$3 WHERE id=$1`, id, row.Name, optionalString(row.Address)); err != nil {
			return "", err
		}
	}
	return "updated", nil
}

func importAsset(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, row domain.ImportRow, previewID *string) (string, error) {
	var site string
	err := tx.QueryRow(ctx, `SELECT id::text FROM sites WHERE external_ref=$1`, row.SiteRef).Scan(&site)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", importRowProblem("Site external reference was not found.")
	}
	if err != nil {
		return "", err
	}
	var equipment *string
	// Match like matchEquipmentModel: a non-empty match from the start of the
	// upper-cased model number, where the longest pattern wins.
	err = tx.QueryRow(ctx, `SELECT (SELECT e.id::text FROM equipment_models e JOIN manufacturers m ON m.id=e.manufacturer_id
		WHERE m.name=$1 AND (e.contributed_by IS NULL OR e.contributed_by=current_tenant())
		  AND coalesce(substring(upper(btrim($2)) FROM '^(' || e.model_pattern || ')'),'') <> ''
		ORDER BY length(e.model_pattern) DESC,e.family,e.id LIMIT 1)`, row.Manufacturer, row.Model).Scan(&equipment)
	if err != nil {
		return "", err
	}
	var id string
	var changed, differentNameplate bool
	var oldSerial *string
	// A lead may have chosen a different matching family in setup. Only
	// auto-match an unlinked unit or a changed nameplate on a refresh.
	err = tx.QueryRow(ctx, `SELECT id::text,serial,choice.family::text,
        lower(manufacturer_text) <> lower($4) OR lower(model_text) <> lower($5)
            OR (serial IS NOT NULL AND serial IS DISTINCT FROM $6::text),
        (site_id,equipment_model_id,manufacturer_text,model_text,serial,refrigerant,installed_on)
        IS DISTINCT FROM ($2::uuid,choice.family,$4::text,$5::text,$6::text,$7::text,$8::text::date)
        FROM assets a CROSS JOIN LATERAL (
            SELECT CASE WHEN lower(a.manufacturer_text)=lower($4) AND lower(a.model_text)=lower($5) AND a.equipment_model_id IS NOT NULL
                THEN a.equipment_model_id ELSE $3::uuid END AS family
        ) choice WHERE a.external_ref=$1 FOR UPDATE OF a`,
		row.ExternalRef, site, equipment, row.Manufacturer, row.Model, optionalString(row.Serial),
		optionalString(row.Refrigerant), optionalString(row.InstalledOn)).Scan(&id, &oldSerial, &equipment, &differentNameplate, &changed)
	isNew := errors.Is(err, pgx.ErrNoRows)
	if err != nil && !isNew {
		return "", err
	}
	if row.Serial != "" {
		var inUse bool
		// Earlier successful preview rows replace live ownership for the same asset.
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
				SELECT FROM assets a WHERE lower(a.manufacturer_text)=lower($1) AND a.serial=$2
				AND ($3='' OR a.id<>NULLIF($3,'')::uuid)
				AND NOT EXISTS (SELECT FROM import_asset_preview_changes p WHERE p.import_id=$4 AND p.external_ref=a.external_ref)
			) OR EXISTS (
				SELECT FROM import_asset_preview_changes p
				WHERE p.import_id=$4 AND lower(p.manufacturer)=lower($1) AND p.serial=$2
			)`, row.Manufacturer, row.Serial, id, previewID).Scan(&inUse); err != nil {
			return "", err
		}
		if inUse {
			return "", importRowProblem("Serial is already assigned to another asset.")
		}
	}
	if !isNew && !changed {
		return "", nil
	}
	if differentNameplate {
		// The asset is locked. A job added since the preview can now
		// depend on this unit, even if it has no diagnostic session yet.
		var inUse bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT FROM jobs WHERE asset_id=$1)", id).Scan(&inUse); err != nil {
			return "", err
		}
		if inUse {
			return "", importRowProblem("This unit has work orders. Correct its nameplate in Assets, or use a new reference for a replacement.")
		}
	}
	err = nil
	if previewID != nil {
		if oldSerial != nil || row.Serial != "" {
			_, err = tx.Exec(ctx, `INSERT INTO import_asset_preview_changes(tenant_id,import_id,external_ref,manufacturer,serial)
				VALUES($1,$2,$3,$4,$5)`, tenant.String(), previewID, row.ExternalRef, row.Manufacturer, optionalString(row.Serial))
		}
	} else if isNew {
		_, err = tx.Exec(ctx, `INSERT INTO assets(id,tenant_id,site_id,equipment_model_id,manufacturer_text,model_text,serial,refrigerant,installed_on,external_ref)
			VALUES(uuidv7(),$1,$2,$3,$4,$5,$6,$7,$8::text::date,$9)`, tenant.String(), site, equipment, row.Manufacturer, row.Model, optionalString(row.Serial), optionalString(row.Refrigerant), optionalString(row.InstalledOn), row.ExternalRef)
	} else {
		_, err = tx.Exec(ctx, `UPDATE assets SET site_id=$2,equipment_model_id=$3,manufacturer_text=$4,model_text=$5,serial=$6,refrigerant=$7,installed_on=$8::text::date WHERE id=$1`,
			id, site, equipment, row.Manufacturer, row.Model, optionalString(row.Serial), optionalString(row.Refrigerant), optionalString(row.InstalledOn))
	}
	if err != nil {
		return "", err
	}
	if isNew {
		return "created", nil
	}
	return "updated", nil
}

func importJobRow(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, row domain.ImportRow, apply bool) (string, error) {
	var asset string
	err := tx.QueryRow(ctx, `SELECT id::text FROM assets WHERE external_ref=$1`, row.AssetRef).Scan(&asset)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", importRowProblem("Asset external reference was not found.")
	}
	if err != nil {
		return "", err
	}
	var assignee *string
	if row.AssignedEmail != "" {
		err := tx.QueryRow(ctx, `SELECT id::text FROM users WHERE email=$1 AND active FOR SHARE`, row.AssignedEmail).Scan(&assignee)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", importRowProblem("Enter the email of an active team member in assigned_email.")
		}
		if err != nil {
			return "", err
		}
	}
	status := "open"
	if row.ClosedAt != nil {
		status = "closed"
	}
	var id, source, previousStatus, previousAsset string
	var previousAssignee *string
	var changed bool
	err = tx.QueryRow(ctx, `SELECT j.id::text,j.source,j.status,coalesce(j.asset_id::text,''),j.assigned_to::text,
		(j.status,j.opened_at,j.closed_at,j.reported_fault,j.resolution_notes,j.assigned_to)
		IS DISTINCT FROM ($2::text,$3::timestamptz,$4::timestamptz,$5::text,$6::text,coalesce($7::uuid,j.assigned_to))
		FROM jobs j WHERE j.external_ref=$1 FOR UPDATE`, row.ExternalRef, status, row.OpenedAt, row.ClosedAt,
		optionalString(row.ReportedFault), optionalString(row.ResolutionNotes), assignee).
		Scan(&id, &source, &previousStatus, &previousAsset, &previousAssignee, &changed)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if apply {
			_, err = tx.Exec(ctx, `INSERT INTO jobs(id,tenant_id,asset_id,external_ref,source,status,opened_at,closed_at,reported_fault,resolution_notes,assigned_to)
				VALUES(uuidv7(),$1,$2,$3,'import',$4,$5,$6,$7,$8,$9)`, tenant.String(), asset, row.ExternalRef, status, row.OpenedAt, row.ClosedAt, optionalString(row.ReportedFault), optionalString(row.ResolutionNotes), assignee)
			if err != nil {
				return "", err
			}
		}
		return "created", nil
	case err != nil:
		return "", err
	case previousAsset != asset || (previousAssignee != nil && assignee != nil && *previousAssignee != *assignee):
		return "", importRowProblem("This reference belongs to another unit or person. Check the existing work order before changing its assignment.")
	case !changed:
		return "", nil
	case source != "import" || previousStatus == "in_progress" || previousStatus == "cancelled":
		return "", importRowProblem("This job already has work recorded in DuctDelta.")
	case previousStatus == "closed" && status == "open":
		return "", importRowProblem("This work order is closed. Reopen it with a lead or use a new reference for a separate visit.")
	}
	// Take a fresh snapshot after locking the job. A field save may have
	// committed while the import waited, even if the job is still open.
	var used bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM sessions WHERE job_id=$1)
		OR EXISTS(SELECT FROM fix_records WHERE job_id=$1)
		OR EXISTS(SELECT FROM job_follow_ups WHERE job_id=$1)`, id).Scan(&used)
	if err != nil {
		return "", err
	}
	if used {
		return "", importRowProblem("This job has field work or a follow-up. Check the work order with the technician.")
	}
	if apply {
		if _, err := tx.Exec(ctx, `UPDATE jobs SET assigned_to=coalesce($2,assigned_to),status=$3,opened_at=$4,closed_at=$5,reported_fault=$6,resolution_notes=$7 WHERE id=$1`,
			id, assignee, status, row.OpenedAt, row.ClosedAt, optionalString(row.ReportedFault), optionalString(row.ResolutionNotes)); err != nil {
			return "", err
		}
	}
	return "updated", nil
}

func optionalString(raw string) *string {
	if raw == "" {
		return nil
	}
	return &raw
}

func (s *TenantData) ImportErrors(ctx context.Context, job domain.ImportJob, visit func(int, []string, string) error) error {
	return WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT row_number,fields,reason FROM import_rejections WHERE import_id=$1 ORDER BY row_number`, job.ImportID.String())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var number int
			var fields []string
			var reason string
			if err := rows.Scan(&number, &fields, &reason); err != nil {
				return err
			}
			if err := visit(number, fields, reason); err != nil {
				return err
			}
		}
		return rows.Err()
	})
}

func (s *TenantData) CompleteImport(ctx context.Context, job domain.ImportJob, key *string) error {
	return WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE imports SET status='done',error_report_key=$2,finished_at=now(),
			asset_preview_completed=(asset_preview_rows IS NOT NULL) WHERE id=$1 AND status='running'`, job.ImportID.String(), key)
		return err
	})
}
func (s *TenantData) FailImport(ctx context.Context, job domain.ImportJob, reason string) error {
	return WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE imports SET status='failed',failure_reason=$2,finished_at=now() WHERE id=$1 AND status IN ('queued','running')`, job.ImportID.String(), reason)
		return err
	})
}
