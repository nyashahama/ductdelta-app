package store_test

import (
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestManualContact(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	admin := auth.Principal{TenantID: f.lead.TenantID, Role: auth.Admin}
	admin.UserID, _ = domain.ParseUserID(uuidText(t, ctx, f.owner))
	runSQL(t, ctx, f.owner, `INSERT INTO users(id,tenant_id,name,email,role)
 VALUES ($1,$2,'Alex Admin','manual@example.test','admin')`, admin.UserID.String(), admin.TenantID.String())
	runSQL(t, ctx, f.owner, `UPDATE users SET role='lead' WHERE id=$1`, f.other.UserID.String())
	contact := func(who auth.Principal, expected domain.UserID, automatic bool, version int) {
		t.Helper()
		got, err := f.app.ManualContact(ctx, who)
		if err != nil || got.ID != expected || got.Automatic != automatic || got.Version != version {
			t.Fatalf("manual contact = %+v, %v", got, err)
		}
	}
	save := func(who auth.Principal, id domain.UserID, version int, want error) {
		t.Helper()
		err := f.app.SetManualContact(ctx, who, id, version, "manual-owner")
		if !errors.Is(err, want) {
			t.Fatalf("set contact: %v, want %v", err, want)
		}
	}
	contact(f.tech, admin.UserID, true, 0)
	save(f.lead, f.lead.UserID, 0, domain.ErrForbidden)
	save(f.tech, f.lead.UserID, 0, domain.ErrForbidden)
	save(admin, f.tech.UserID, 0, domain.ErrNotFound)
	save(admin, f.other.UserID, 0, domain.ErrNotFound)
	save(admin, f.lead.UserID, -1, domain.ErrValidation)
	save(admin, f.lead.UserID, 0, nil)
	save(admin, f.lead.UserID, 0, nil)
	save(admin, admin.UserID, 0, domain.ErrVersionMismatch)
	contact(f.tech, f.lead.UserID, false, 1)
	contact(f.other, f.other.UserID, true, 0)
	for _, who := range []auth.Principal{admin, f.lead} {
		setup, err := f.app.OfficeSetup(ctx, who, domain.AssetID{}, false)
		if err != nil || setup.Contact.ID != f.lead.UserID || (who.Role == auth.Admin && len(setup.Contacts) != 2) || (who.Role == auth.Lead && len(setup.Contacts) != 0) {
			t.Fatalf("setup = %+v, %v", setup, err)
		}
	}
	runSQL(t, ctx, f.owner, `UPDATE users SET active=false,deactivated_at=now() WHERE id=$1`, f.lead.UserID.String())
	contact(f.tech, admin.UserID, true, 1)
	save(admin, f.lead.UserID, 1, domain.ErrNotFound)
	save(admin, admin.UserID, 1, nil)
	runSQL(t, ctx, f.owner, `UPDATE users SET active=true,deactivated_at=NULL WHERE id=$1`, f.lead.UserID.String())
	contact(f.tech, admin.UserID, false, 2)
	save(admin, f.lead.UserID, 1, domain.ErrVersionMismatch)
	var n int
	err := f.owner.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE tenant_id=$1 AND action='manual_contact.changed'`, admin.TenantID.String()).Scan(&n)
	if err != nil || n != 2 {
		t.Fatalf("expected two contact changes, got %d, %v", n, err)
	}
	runSQL(t, ctx, f.owner, `UPDATE users SET role='tech' WHERE id=$1`, admin.UserID.String())
	contact(f.tech, f.lead.UserID, true, 2)
	save(admin, f.lead.UserID, 2, domain.ErrForbidden)
	runSQL(t, ctx, f.owner, `UPDATE users SET role='tech' WHERE id=$1`, f.lead.UserID.String())
	if c, err := f.app.ManualContact(ctx, f.tech); err != nil || !c.ID.IsZero() || c.Name != "" {
		t.Fatalf("unassigned: %+v %v", c, err)
	}
}
