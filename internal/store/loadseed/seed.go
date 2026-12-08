package loadseed

import (
	"context"
	"crypto/sha256"

	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	vec "github.com/pgvector/pgvector-go"
	vectorpgx "github.com/pgvector/pgvector-go/pgx"
)

type Account struct {
	Token     string `json:"token"`
	AssetID   string `json:"asset_id"`
	SessionID string `json:"session_id,omitempty"`
}
type Tenant struct {
	ID        string    `json:"id"`
	ModelID   string    `json:"model_id"`
	Documents int       `json:"documents"`
	Accounts  []Account `json:"accounts"`
}
type Fixture struct {
	Tenants []Tenant `json:"tenants"`
}

func newID() string { return uuid.Must(uuid.NewV7()).String() }

// VerifySocket rejects writable seeding against a listener, another database,
// or any cluster outside the disposable run directory.
func VerifySocket(ctx context.Context, conn *pgx.Conn, dir string) error {
	var db, user string
	connection := conn.Config()
	var socket bool
	if err := conn.QueryRow(ctx, `SELECT current_database(),current_user,
	    inet_server_addr() IS NULL AND current_setting('listen_addresses')=''`).Scan(&db, &user, &socket); err != nil {
		return err
	}
	expected := filepath.Join(dir, "socket")
	if !filepath.IsAbs(dir) || !strings.HasPrefix(filepath.Base(dir), "ductdelta-load-") || db != "ductdelta_load" || connection.Host != expected || !socket || user != "ductdelta_owner" {
		return errors.New("load seeding requires its disposable Unix-socket database")
	}
	return nil
}

func Seed(ctx context.Context, dsn, dir string, profile Profile, log io.Writer) (Fixture, error) {
	var fixture Fixture
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return fixture, err
	}
	defer func() { _ = conn.Close(context.Background()) }()
	if err := VerifySocket(ctx, conn, dir); err != nil {
		return fixture, err
	}
	var empty bool
	if err := conn.QueryRow(ctx, "SELECT NOT EXISTS(SELECT 1 FROM tenants)").Scan(&empty); err != nil {
		return fixture, err
	}
	if !empty {
		return fixture, errors.New("load fixture database must be empty")
	}
	if err := vectorpgx.RegisterTypes(ctx, conn); err != nil {
		return fixture, err
	}
	// Build indexes after binary COPY. Building the index per inserted page
	// inflates seed time and compares a different cache state.
	if _, err := conn.Exec(ctx, "DROP INDEX pages_embedding"); err != nil {
		return fixture, err
	}
	manufacturer := newID()
	if _, err := conn.Exec(ctx, "INSERT INTO manufacturers(id,name) VALUES($1,'Load Fixture')", manufacturer); err != nil {
		return fixture, err
	}
	secret := sha256.Sum256([]byte("disposable load-only authorization"))
	credentials, err := auth.NewCredentials(secret[:])
	if err != nil {
		return fixture, err
	}
	start := time.Now()
	for i := range profile.Tenants {
		t, err := seedTenant(ctx, conn, credentials, profile, manufacturer, i)
		if err != nil {
			return fixture, fmt.Errorf("seed tenant %d: %w", i, err)
		}
		fixture.Tenants = append(fixture.Tenants, t)
		_, _ = fmt.Fprintf(log, "seeded tenant %d/%d, %d pages, elapsed %s\n", i+1, profile.Tenants, t.Documents*profile.PagesPerDoc, time.Since(start).Round(time.Second))
	}
	_, _ = fmt.Fprintf(log, "building HNSW after %s\n", time.Since(start).Round(time.Second))
	if _, err := conn.Exec(ctx, "CREATE INDEX pages_embedding ON pages USING hnsw (embedding vector_cosine_ops)"); err != nil {
		return fixture, err
	}
	for _, statement := range []string{"ANALYZE pages", "ANALYZE fault_codes", "ANALYZE documents", "ANALYZE document_models", "ANALYZE jobs", "ANALYZE fix_records"} {
		if _, err := conn.Exec(ctx, statement); err != nil {
			return fixture, err
		}
	}
	_, _ = fmt.Fprintf(log, "indexed fixture after %s\n", time.Since(start).Round(time.Second))
	return fixture, nil
}

func seedTenant(ctx context.Context, conn *pgx.Conn, credentials *auth.Credentials, p Profile, manufacturer string, index int) (Tenant, error) {
	t := Tenant{ID: newID(), ModelID: newID(), Documents: p.Documents(index)}
	err := pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		site, asset := newID(), newID()
		name := fmt.Sprintf("Load-%03d", index+1)
		for _, q := range []struct {
			sql  string
			args []any
		}{
			{"INSERT INTO tenants(id,name,llm_daily_budget_usd) VALUES($1,$2,100000)", []any{t.ID, name}},
			{"INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) VALUES($1,$2,$3,$3,'rooftop')", []any{t.ModelID, manufacturer, name}},
			{"INSERT INTO sites(id,tenant_id,name) VALUES($1,$2,$3)", []any{site, t.ID, name}},
			{"INSERT INTO assets(id,tenant_id,site_id,equipment_model_id,manufacturer_text,model_text) VALUES($1,$2,$3,$4,'Load Fixture',$5)", []any{asset, t.ID, site, t.ModelID, name}},
		} {
			if _, err := tx.Exec(ctx, q.sql, q.args...); err != nil {
				return err
			}
		}
		users := []string{}
		for j := range p.UsersPerTenant {
			user := newID()
			users = append(users, user)
			token, err := credentials.NewToken()
			if err != nil {
				return err
			}
			hash := sha256.Sum256([]byte(token))
			if _, err := tx.Exec(ctx, "INSERT INTO users(id,tenant_id,email,name,role) VALUES($1,$2,$3,'Load Technician','tech')",
				user, t.ID, fmt.Sprintf("load-%03d-%03d@example.test", index, j)); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO auth_sessions(tenant_id,user_id,token_hash,kind,expires_at,absolute_expires_at)
				VALUES($1,$2,$3,'bearer',now()+interval '4 hours',now()+interval '8 hours')`, t.ID, user, hash[:]); err != nil {
				return err
			}
			account := Account{Token: token, AssetID: asset}
			if j < p.WatchersPerTenant {
				account.SessionID, err = seedSession(ctx, tx, t.ID, asset, user)
				if err != nil {
					return err
				}
			}
			t.Accounts = append(t.Accounts, account)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by,status,opened_at,closed_at,reported_fault)
		 SELECT uuidv7(),$1,$2,u.id,u.id,'closed',now()-interval '120 days'-i*interval '1 day',
		   now()-interval '120 days'-i*interval '1 day','Synthetic compressor maintenance'
		 FROM generate_series(1,$3) i JOIN LATERAL (SELECT ($4::text[])[1+(i%cardinality($4::text[]))]::uuid AS id) u ON true`,
			t.ID, asset, p.JobsPerTenant, users); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,confirmed_at,editable_until)
		 SELECT uuidv7(),tenant_id,id,asset_id,reported_fault,'Synthetic terminal wear','Recorded readback',created_by,closed_at,closed_at FROM jobs
		 WHERE tenant_id=$1 AND status='closed'`, t.ID); err != nil {
			return err
		}
		docs := []string{}
		for j := range t.Documents {
			doc := newID()
			docs = append(docs, doc)
			digest := sha256.Sum256([]byte(doc))
			blob := fmt.Sprintf("t/%s/uploads/%s.pdf", t.ID, newID())
			if _, err := tx.Exec(ctx, `INSERT INTO uploads(key,tenant_id,kind,bytes,content_type,sha256,uploaded_by,referenced_at)
			 VALUES($1,$2,'manual',1000,'application/pdf',$3,$4,now())`, blob, t.ID, digest[:], users[0]); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,page_count,status,uploaded_by)
			 VALUES($1,$2,$3,'service',$4,$5,$6,'ready',$7)`, doc, t.ID, fmt.Sprintf("%s Service %02d", name, j+1), blob, digest[:], p.PagesPerDoc, users[0]); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "INSERT INTO document_models(tenant_id,document_id,equipment_model_id) VALUES($1,$2,$3)", t.ID, doc, t.ModelID); err != nil {
				return err
			}
		}
		tenantUUID := uuid.MustParse(t.ID)
		docIDs := []uuid.UUID{}
		for _, id := range docs {
			docIDs = append(docIDs, uuid.MustParse(id))
		}
		count := len(docIDs) * p.PagesPerDoc
		_, err := tx.CopyFrom(ctx, pgx.Identifier{"pages"}, []string{
			"tenant_id", "document_id", "number", "status", "image_key", "text", "text_source", "kind", "embedding",
		}, pgx.CopyFromSlice(count, func(n int) ([]any, error) {
			doc := docIDs[n/p.PagesPerDoc]
			num := n%p.PagesPerDoc + 1
			topic := n % len(Topics)
			text := fmt.Sprintf("%s manual. %s inspection uses synthetic equipment references. Unit sequence %d. E33 discharge code and catalog part LOAD1234.", name, Topics[topic], num)
			key := fmt.Sprintf("t/%s/pages/%s/%d.png", t.ID, doc, num)
			return []any{tenantUUID, doc, num, "done", key, text, "pdf", "procedure", vec.NewVector(Vector(topic, uint64(index*1_000_000+n)))}, nil // #nosec G115 -- Bounded synthetic tenant and page indices.
		}))
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning,probable_causes)
		 SELECT tenant_id,document_id,id,'E'||(32+number)::text,'Synthetic discharge check',ARRAY['Synthetic airflow restriction']
		   FROM pages WHERE tenant_id=$1 AND number<=$2`, t.ID, p.CodesPerDoc); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO parts(tenant_id,document_id,page_id,part_number,description)
		 SELECT tenant_id,document_id,id,'LOAD1234','Synthetic contactor' FROM pages WHERE tenant_id=$1 AND number=1`, t.ID)
		return err
	})
	return t, err
}

func seedSession(ctx context.Context, tx pgx.Tx, tenant, asset, user string) (string, error) {
	job, session := newID(), newID()
	if _, err := tx.Exec(ctx, "INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by,status) VALUES($1,$2,$3,$4,$4,'in_progress')",
		job, tenant, asset, user); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, "INSERT INTO sessions(id,tenant_id,job_id,started_by,next_seq) VALUES($1,$2,$3,$4,3)", session, tenant, job, user); err != nil {
		return "", err
	}
	_, err := tx.Exec(ctx, `INSERT INTO session_events(id,tenant_id,session_id,seq,actor,actor_user_id,kind,payload)
	   VALUES(uuidv7(),$1,$2,1,'tech',$3,'symptom','{"v":1,"text":"Synthetic fault","source":"typed","photo_keys":[]}'),
	         (uuidv7(),$1,$2,2,'brain',NULL,'step_card','{"v":1,"step_number":1,"for_seq":1,"card":{"kind":"ask","title":"Record observation","instruction":"Describe the symptom.","citations":[],"safety":[],"hypotheses":[]},"validation":{}}')`,
		tenant, session, user)
	return session, err
}

// AuthSecret is a deterministic load-only config value unused outside the
// isolated service binary.
func AuthSecret() []byte {
	secret := sha256.Sum256([]byte("disposable load-only authorization"))
	return secret[:]
}

// CheckDSN enforces the socket path before opening a connection.
func CheckDSN(dsn, dir, user string) error {
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		return errors.New("invalid load database settings")
	}
	if !filepath.IsAbs(dir) || !strings.HasPrefix(filepath.Base(dir), "ductdelta-load-") ||
		cfg.Host != filepath.Join(dir, "socket") || cfg.User != user || cfg.Database != "ductdelta_load" || len(cfg.Fallbacks) > 0 {
		return errors.New("load harness requires its isolated Unix-socket database")
	}
	return nil
}

func CheckOwnerDSN(ctx context.Context, dsn, dir string) error {
	if err := CheckDSN(dsn, dir, "ductdelta_owner"); err != nil {
		return err
	}
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close(context.Background()) }()
	return VerifySocket(ctx, conn, dir)
}
