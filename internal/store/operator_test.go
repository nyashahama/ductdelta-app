package store_test

import (
	"context"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"testing"
)

type serviceFixture struct{ tenant, user, site, asset, job, doc, page, session string }

func seedServiceFixture(t *testing.T, ctx context.Context, c *pgx.Conn, label string) serviceFixture {
	t.Helper()
	id := func() string { return uuid.Must(uuid.NewV7()).String() }
	f := serviceFixture{id(), id(), id(), id(), id(), id(), id(), id()}
	runSQL(t, ctx, c, "INSERT INTO tenants(id,name) VALUES($1,$2)", f.tenant, label)
	runSQL(t, ctx, c, "INSERT INTO users(id,tenant_id,name,email,role) VALUES($1,$2,$3,$4,'tech')", f.user, f.tenant, label, f.user+"@example.test")
	runSQL(t, ctx, c, "INSERT INTO sites(id,tenant_id,name) VALUES($1,$2,'Synthetic location')", f.site, f.tenant)
	runSQL(t, ctx, c, "INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text) VALUES($1,$2,$3,'Synthetic','DD-Test')", f.asset, f.tenant, f.site)
	runSQL(t, ctx, c, "INSERT INTO jobs(id,tenant_id,asset_id,created_by,assigned_to,status)VALUES($1,$2,$3,$4,$4,'in_progress')", f.job, f.tenant, f.asset, f.user)
	key := "t/" + f.tenant + "/uploads/" + id()
	runSQL(t, ctx, c, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,sha256,referenced_at)VALUES($1,$2,'manual','application/pdf',100,$3,decode(repeat('11',32),'hex'),now())", key, f.tenant, f.user)
	runSQL(t, ctx, c, "INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,status,uploaded_by)VALUES($1,$2,'Synthetic manual','service',$3,decode(repeat('11',32),'hex'),'ready',$4)", f.doc, f.tenant, key, f.user)
	runSQL(t, ctx, c, "INSERT INTO pages(id,tenant_id,document_id,number,status,image_key,text,text_source,kind)VALUES($1,$2,$3,1,'done',$4,'Synthetic diagram','pdf','wiring')", f.page, f.tenant, f.doc, domain.PageImageKey(f.tenant, f.doc, 1))
	runSQL(t, ctx, c, "INSERT INTO sessions(id,tenant_id,job_id,started_by,state_version,next_seq,pending_step_for_seq,pending_step_attempt,pending_step_lease_until)VALUES($1,$2,$3,$4,0,2,1,uuidv7(),now()+interval '1 min')", f.session, f.tenant, f.job, f.user)
	runSQL(t, ctx, c, `INSERT INTO session_events(id,tenant_id,session_id,seq,actor,actor_user_id,kind,payload)VALUES(uuidv7(),$1,$2,1,'tech',$3,'symptom','{"v":1,"text":"Synthetic noise","source":"typed"}')`, f.tenant, f.session, f.user)
	return f
}
func TestOperatorBackfillsAreScopedAndResumable(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	c := connectOwner(t, ctx, pg.OwnerDSN)
	a := seedServiceFixture(t, ctx, c, "First")
	b := seedServiceFixture(t, ctx, c, "Second")
	tid, _ := domain.ParseTenantID(a.tenant)
	for range 2 {
		if _, err := store.BackfillEmbeddings(ctx, pg.OwnerDSN, &tid, 1); err != nil {
			t.Fatal(err)
		}
	}
	var n int
	if err := c.QueryRow(ctx, "SELECT count(*) FROM river.river_job WHERE kind='embed_page' AND args->>'tenant_id'=$1", a.tenant).Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if err := c.QueryRow(ctx, "SELECT count(*) FROM river.river_job WHERE kind='embed_page' AND args->>'tenant_id'=$1", b.tenant).Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	runSQL(t, ctx, c, "UPDATE sessions SET status='closed',pending_step_for_seq=NULL,pending_step_attempt=NULL,pending_step_lease_until=NULL WHERE id=$1", b.session)
	if n, err := store.RebuildSessionStates(ctx, pg.OwnerDSN, domain.StateVersion, 1); err != nil || n != 2 {
		t.Fatal(n, err)
	}
	if n, err := store.RebuildSessionStates(ctx, pg.OwnerDSN, domain.StateVersion, 1); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	if err := c.QueryRow(ctx, `SELECT count(*) FROM sessions WHERE state_version=1 AND state#>>'{symptom,text}'='Synthetic noise' AND state->>'status'=status
 AND ((status='active' AND pending_step_for_seq=1) OR status='closed')`).Scan(&n); err != nil || n != 2 {
		t.Fatal(n, err)
	}
}
