package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (f *Field) ListTechnicians(ctx context.Context, actor auth.Principal) ([]domain.StaffChoice, error) {
	var choices []domain.StaffChoice
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		var err error
		choices, err = staffChoices(ctx, tx, "tech")
		return err
	})
	return choices, err
}

func staffChoices(ctx context.Context, tx pgx.Tx, roles ...string) ([]domain.StaffChoice, error) {
	var choices []domain.StaffChoice
	rows, err := tx.Query(ctx, "SELECT id,name,email::text FROM users WHERE active AND role=ANY($1) ORDER BY name,email", roles)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id pgtype.UUID
		var c domain.StaffChoice
		if err := rows.Scan(&id, &c.Name, &c.Email); err != nil {
			return nil, err
		}
		c.ID = domain.UserID(id.Bytes)
		choices = append(choices, c)
	}
	return choices, rows.Err()
}

// Use the CSV importer's anchored catalogue match and precedence. Catalogue RLS
// limits results to operator models and this company's contributions.
const matchingFamilies = `SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'manufacturer',m.name,'family',e.family,'kind',e.kind)
 ORDER BY length(e.model_pattern) DESC,e.family,e.id),'[]'::jsonb)
 FROM equipment_models e JOIN manufacturers m ON m.id=e.manufacturer_id
 WHERE m.name=unit.make::citext AND coalesce(substring(upper(btrim(unit.model)) FROM '^('||e.model_pattern||')'),'')<>''`

func (f *Field) MatchingFamilies(ctx context.Context, actor auth.Principal, manufacturer, model string) ([]domain.EquipmentModel, error) {
	var matches []domain.EquipmentModel
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT (`+matchingFamilies+`) FROM (VALUES($1::text,$2::text)) unit(make,model)`, manufacturer, model).Scan(&matches)
	})
	return matches, err
}

func (f *Field) OfficeSetup(ctx context.Context, actor auth.Principal, before domain.AssetID, missing bool) (domain.OfficeSetup, error) {
	const limit = 25
	var data domain.OfficeSetup
	err := withTenantSnapshot(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		if err := readManualContact(ctx, tx, &data.Contact); err != nil {
			return err
		}
		if actor.Role == auth.Admin {
			choices, err := staffChoices(ctx, tx, "lead", "admin")
			if err != nil {
				return err
			}
			data.Contacts = choices
		}
		err := tx.QueryRow(ctx, `SELECT count(*) FILTER(WHERE role='tech'),count(*) FILTER(WHERE role='lead'),
 (SELECT count(*) FROM documents WHERE status='ready'),
 (SELECT count(*) FROM documents WHERE status='ready_with_gaps'),
 (SELECT count(*) FROM assets),
 (SELECT count(*) FROM jobs j JOIN users u ON u.id=j.assigned_to WHERE u.active AND u.role='tech'
    AND j.status IN ('open','in_progress') AND j.asset_id IS NOT NULL)
 FROM users WHERE active`).Scan(&data.Technicians, &data.Leads, &data.Manuals, &data.Partial, &data.UnitsTotal, &data.Assigned)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `WITH coverage AS (
 SELECT dm.equipment_model_id,count(*) FILTER(WHERE d.status='ready') AS ready,
 count(*) FILTER(WHERE d.status='ready_with_gaps') AS partial,
 count(*) > count(DISTINCT d.kind) AS compare_revisions
 FROM document_models dm JOIN documents d ON d.id=dm.document_id
 WHERE d.status IN ('ready','ready_with_gaps') GROUP BY dm.equipment_model_id
 ), unit AS (
 SELECT a.id,a.version,a.manufacturer_text AS make,a.model_text AS model,
 concat_ws(' · ',s.name,a.manufacturer_text||' '||a.model_text,a.serial,a.external_ref) AS label,
 e.id AS model_id,coalesce(e.family,'') AS family,coalesce(c.ready,0) AS ready,
 coalesce(c.partial,0) AS partial,coalesce(c.compare_revisions,false) AS compare_revisions
 FROM assets a JOIN sites s ON s.id=a.site_id LEFT JOIN equipment_models e ON e.id=a.equipment_model_id
 LEFT JOIN coverage c ON c.equipment_model_id=a.equipment_model_id
 WHERE ($1::uuid IS NULL OR a.id<$1) AND (NOT $2::boolean OR coalesce(c.ready,0)=0 OR c.partial>0)
 ORDER BY a.id DESC LIMIT $3)
 SELECT id,version,label,model_id,family,ready,partial,compare_revisions,(`+matchingFamilies+`) FROM unit ORDER BY id DESC`, pgUUID(before), missing, limit+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if len(data.Units) == limit {
				data.Next = data.Units[limit-1].ID
				break
			}
			var unit domain.UnitCoverage
			var id, linked pgtype.UUID
			if err := rows.Scan(&id, &unit.Version, &unit.Label, &linked, &unit.Linked, &unit.Ready,
				&unit.Partial, &unit.CompareRevisions, &unit.Matches); err != nil {
				return err
			}
			unit.ID = domain.AssetID(id.Bytes)
			unit.LinkedID = domain.EquipmentModelID(linked.Bytes)
			data.Units = append(data.Units, unit)
		}
		return rows.Err()
	})
	return data, err
}

func (f *Field) OfficeOverview(ctx context.Context, actor auth.Principal) (domain.OfficeOverview, error) {
	var data domain.OfficeOverview
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		if err := auth.Require(actor, auth.ViewTenantJobs, auth.Resource{TenantID: actor.TenantID}); err != nil {
			return err
		}
		if err := readManualContact(ctx, tx, &data.Contact); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `WITH coverage AS (
 SELECT dm.equipment_model_id, bool_or(d.status='ready') AS ready, bool_or(d.status='ready_with_gaps') AS partial
 FROM document_models dm JOIN documents d ON d.id=dm.document_id GROUP BY dm.equipment_model_id
), units AS (
 SELECT count(*) AS total,count(*) FILTER (WHERE NOT coalesce(c.ready,false) OR c.partial) AS gaps
 FROM assets a LEFT JOIN coverage c ON c.equipment_model_id=a.equipment_model_id
), updates AS (
 SELECT count(*) AS total,count(*) FILTER(WHERE f.update_by <= (now() AT TIME ZONE t.time_zone)::date) AS due
 FROM job_follow_ups f JOIN jobs j ON j.id=f.job_id JOIN tenants t ON t.id=j.tenant_id
 WHERE f.retired_at IS NULL AND j.status IN ('open','in_progress')
)
SELECT units.total,units.gaps,updates.total,updates.due,
 (SELECT count(*) FROM jobs WHERE status IN ('open','in_progress')),
 (SELECT count(*) FROM fix_records WHERE reviewed_at IS NULL),
 (SELECT count(*) FROM lead_requests r JOIN sessions s ON s.id=r.session_id JOIN users u ON u.id=r.recipient_id
  WHERE r.recipient_id=$1 AND r.answered_at IS NULL AND r.cancelled_at IS NULL AND u.active AND u.role IN ('lead','admin')
  AND s.status IN ('active','concluded'))
FROM units CROSS JOIN updates`, pgUUID(actor.UserID)).Scan(
			&data.Units, &data.UnitGaps, &data.FollowUps, &data.Due, &data.OpenJobs, &data.Unreviewed, &data.Inbox)
	})
	return data, err
}
