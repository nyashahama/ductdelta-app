package store_test

import (
	"fmt"
	"strconv"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// A page of fixes carries each record's own parts, refrigerant, callbacks and
// asset summary, however the store gathers them.
func TestListFixesKeepsEachRecordsDetails(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, owner, "Fix list")
	runSQL(t, ctx, owner, `UPDATE tenants SET unit_system='metric' WHERE id=$1`, f.tenant)
	runSQL(t, ctx, owner, `INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text,serial) VALUES(uuidv7(),$1,$2,'Second maker','SM-2','SER-2')`, f.tenant, f.site)
	const fixes = 4
	for i := range fixes {
		model := "DD-Test"
		if i%2 == 1 {
			model = "SM-2"
		}
		runSQL(t, ctx, owner, `WITH a AS (SELECT id FROM assets WHERE tenant_id=$1 AND model_text=$3),
			j AS (INSERT INTO jobs(id,tenant_id,asset_id,created_by,assigned_to,status) SELECT uuidv7(),$1,a.id,$2,$2,'in_progress' FROM a RETURNING id,asset_id),
			r AS (INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,editable_until,fault_codes)
				SELECT uuidv7(),$1,j.id,j.asset_id,'Symptom '||$4,'Cause '||$4,'Action '||$4,$2,now()+interval '1 day',ARRAY['E'||$4] FROM j RETURNING id)
			INSERT INTO parts_used(tenant_id,fix_record_id,part_number,description,quantity)
			SELECT $1,r.id,'P'||$4||'-'||n,'Part '||n,n FROM r, generate_series(1,$5::int) n`, f.tenant, f.user, model, fmt.Sprint(i), i+1)
		if i%2 == 0 {
			runSQL(t, ctx, owner, `INSERT INTO refrigerant_log(tenant_id,fix_record_id,refrigerant,charged_lb)
				SELECT $1,id,'R410A',$3 FROM fix_records WHERE tenant_id=$1 AND root_cause='Cause '||$2`, f.tenant, fmt.Sprint(i), i+1)
			runSQL(t, ctx, owner, `INSERT INTO callbacks(tenant_id,fix_record_id,later_job_id,days_after,related,rationale,decided_by)
				SELECT $1,r.id,$3,$2::int,true,'Synthetic rationale','labeller' FROM fix_records r WHERE tenant_id=$1 AND root_cause='Cause '||$2`, f.tenant, fmt.Sprint(i), f.job)
		}
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	tenant, _ := domain.ParseTenantID(f.tenant)
	user, _ := domain.ParseUserID(f.user)
	got, err := store.NewField(pool).ListFixes(ctx, auth.Principal{TenantID: tenant, UserID: user, Role: auth.Lead}, domain.FixFilter{Limit: 101})
	if err != nil || len(got) != fixes {
		t.Fatalf("listed %d fixes, %v", len(got), err)
	}
	for _, fix := range got {
		i := strings.TrimPrefix(fix.RootCause, "Cause ")
		n, err := strconv.Atoi(i)
		if err != nil {
			t.Fatal(err)
		}
		if len(fix.PartsUsed) != n+1 || fix.PartsUsed[0].PartNumber != "P"+i+"-1" || len(fix.FaultCodes) != 1 || fix.FaultCodes[0] != "E"+i {
			t.Errorf("fix %s parts = %+v, codes = %v", i, fix.PartsUsed, fix.FaultCodes)
		}
		wantModel, wantRefrigerant := "DD-Test", 1
		if n%2 == 1 {
			wantModel, wantRefrigerant = "SM-2", 0
		}
		if len(fix.Refrigerant) != wantRefrigerant || len(fix.Callbacks) != wantRefrigerant {
			t.Errorf("fix %s refrigerant = %+v, callbacks = %+v", i, fix.Refrigerant, fix.Callbacks)
		}
		if wantRefrigerant == 1 && (fix.Refrigerant[0].ChargedLB != float64(n+1) || int(fix.Callbacks[0].DaysAfter) != n) {
			t.Errorf("fix %s refrigerant = %+v, callbacks = %+v", i, fix.Refrigerant, fix.Callbacks)
		}
		if !strings.Contains(fix.FSMSummary, wantModel) || !strings.Contains(fix.FSMSummary, "Cause "+i) {
			t.Errorf("fix %s summary = %q", i, fix.FSMSummary)
		}
	}
}
