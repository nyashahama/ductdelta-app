package store_test

import (
	"context"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"strings"
	"testing"
)

type deletionProbe struct {
	calls       map[string]int
	unavailable bool
}

func (p *deletionProbe) Delete(_ context.Context, key string) error {
	p.calls[key]++
	if p.unavailable {
		return errors.New("synthetic storage outage")
	}
	return nil
}

func TestRetentionHonorsCutoffsAndRecoversRemoteDeletes(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	objects := &deletionProbe{calls: map[string]int{}, unavailable: true}
	svc := app.Retention{Repository: store.NewRetention(pool), Objects: objects}
	counts := func(query string, want int) {
		t.Helper()
		var n int
		if err := owner.QueryRow(ctx, query).Scan(&n); err != nil || n != want {
			t.Fatalf("%s: got %d want %d error=%v", query, n, want, err)
		}
	}
	for n := range 2 {
		tenant, user := uuid.NewString(), uuid.NewString()
		runSQL(t, ctx, owner, "INSERT INTO tenants(id,name) VALUES($1,'Synthetic')", tenant)
		runSQL(t, ctx, owner, "INSERT INTO users(id,tenant_id,email,name,role,active,deactivated_at) VALUES($1,$2,$3,'Synthetic','tech',false,now()-interval '31 days')", user, tenant, fmt.Sprintf("old%d@example.test", n))
		runSQL(t, ctx, owner, "INSERT INTO users(tenant_id,email,name,role,active,deactivated_at) VALUES($1,$2,'Recent','tech',false,now()-interval '29 days')", tenant, fmt.Sprintf("new%d@example.test", n))
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,created_at,referenced_at)
 SELECT 't/'||$1::text||'/uploads/'||tag,$1::uuid,kind,mime,100,$2,now()-age,linked
 FROM (VALUES ('old','photo','image/jpeg',interval '25 hours',NULL::timestamptz),('new','photo','image/jpeg',interval '23 hours',NULL),('audio','audio','audio/wav',interval '91 days',now()),('recent-audio','audio','audio/wav',interval '89 days',now())) v(tag,kind,mime,age,linked)`, tenant, user)
		runSQL(t, ctx, owner, `INSERT INTO auth_codes(email,code_hash,created_at,expires_at) SELECT $1,decode(repeat('00',32),'hex'),now()-age,now() FROM (VALUES (interval '25 hours'),(interval '23 hours')) v(age)`, fmt.Sprintf("old%d@example.test", n))
		runSQL(t, ctx, owner, `INSERT INTO idempotency_keys(tenant_id,key,request_hash,status_code,response,created_at) SELECT $1,uuidv7(),'x',200,'{}',now()-age FROM (VALUES(interval '31 days'),(interval '29 days'))v(age)`, tenant)
		runSQL(t, ctx, owner, `INSERT INTO auth_sessions(tenant_id,user_id,token_hash,kind,expires_at,absolute_expires_at) SELECT $1,$2,uuid_send(uuidv7()),'bearer',now()-age,now() FROM (VALUES(interval '31 days'),(interval '29 days'))v(age)`, tenant, user)
		runSQL(t, ctx, owner, `INSERT INTO audit_log(tenant_id,action,subject_type,at) VALUES ($1,'old_entry','fixture',now()-interval '25 months'),($1,'new_entry','fixture',now())`, tenant)
		runSQL(t, ctx, owner, `INSERT INTO llm_calls(tenant_id,purpose,model,input_tokens,output_tokens,cost_usd,latency_ms,created_at) SELECT $1,'bench','synthetic',1,1,0,0,now()-age FROM (VALUES(interval '14 months'),(interval '12 months'))v(age)`, tenant)
	}
	if err := svc.SweepUploads(ctx, false); err == nil {
		t.Fatal("storage outage was hidden")
	}
	counts("SELECT count(*) FROM uploads WHERE purged_at IS NOT NULL AND purge_reason='unreferenced'", 2)
	objects.unavailable = false
	for range 2 {
		if err := svc.SweepUploads(ctx, false); err != nil {
			t.Fatal(err)
		}
		if err := svc.SweepUploads(ctx, true); err != nil {
			t.Fatal(err)
		}
		if err := svc.Repository.CleanupAuth(ctx); err != nil {
			t.Fatal(err)
		}
		if err := svc.Repository.AnonymizeUsers(ctx); err != nil {
			t.Fatal(err)
		}
		if err := svc.Repository.PurgeLogs(ctx); err != nil {
			t.Fatal(err)
		}
	}
	counts("SELECT count(*) FROM uploads", 6)
	counts("SELECT count(*) FROM uploads WHERE purged_at IS NOT NULL AND purge_reason IS NULL", 2)
	counts("SELECT count(*) FROM users WHERE name='Former User' AND email LIKE 'deleted-%@anonymized.invalid'", 2)
	counts("SELECT count(*) FROM users WHERE anonymized_at IS NULL", 2)
	counts("SELECT count(*) FROM auth_codes", 2)
	counts("SELECT count(*) FROM idempotency_keys", 2)
	counts("SELECT count(*) FROM auth_sessions", 2)
	counts("SELECT count(*) FROM llm_calls", 2)
	counts("SELECT count(*) FROM audit_log WHERE action='old_entry'", 0)
	counts("SELECT count(*) FROM audit_log WHERE action='audio_purged'", 2)
	counts("SELECT count(*) FROM audit_log WHERE action='user_anonymized'", 2)
	for k, n := range objects.calls {
		if (strings.HasSuffix(k, "/old") && n == 2) || (strings.HasSuffix(k, "/audio") && n == 1) {
			continue
		}
		t.Fatalf("unexpected object deletion: %s count %d", k, n)
	}
}
