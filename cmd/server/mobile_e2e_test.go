//go:build browser

package main

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/store/browserseed"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// TestMobileFieldFlow drives the exported mobile web build through a
// technician's day: sign in, identify a unit, diagnose it, close out, search
// the manuals, and settle a change the server refused after working offline.
// Everything is synthetic and local: a disposable PostgreSQL cluster, an
// in-memory object store and a scripted diagnostic model.
func TestMobileFieldFlow(t *testing.T) {
	runMobileFixture(t, "../../scripts/mobile-e2e.py")
}

const officeScript = "../../scripts/field-to-office.py"

func TestFieldToOfficeFlow(t *testing.T) {
	runMobileFixture(t, officeScript)
}

func runMobileFixture(t *testing.T, script string) {
	t.Helper()
	dist := os.Getenv("MOBILE_WEB_DIST")
	if dist == "" {
		t.Skip("set MOBILE_WEB_DIST to the output of `npx expo export --platform web`")
	}
	if _, err := os.Stat(filepath.Join(dist, "index.html")); err != nil {
		t.Fatalf("MOBILE_WEB_DIST: %v", err)
	}
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	tenant, err := store.ProvisionTenant(ctx, pg.OwnerDSN, store.TenantSetup{
		Name: "Brightline Mechanical", AdminName: "Synthetic dispatcher", AdminEmail: "dispatch@example.test",
		TimeZone: "UTC", Units: "imperial", Budget: "25",
	})
	if err != nil {
		t.Fatal(err)
	}
	owner, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	day := seedFieldDay(ctx, t, owner, tenant.String())

	objects := &memoryObjects{items: map[string]storedObject{}}
	assistant := &scriptedModel{day: day}
	assistant.wrongPart.Store(script == officeScript)
	model := httptest.NewServer(assistant)
	defer model.Close()
	// One origin serves the app, the API and the object store, so the page can
	// be cross-origin isolated for SQLite's WebAssembly worker.
	mux := http.NewServeMux()
	front := httptest.NewServer(isolated(mux))
	defer front.Close()
	secret := bytes.Repeat([]byte("m"), 32)
	api, _ := startPrivateServer(t, pg.AppDSN, secret, "BASE_URL="+front.URL,
		"BLOB_ENDPOINT="+front.URL, "BLOB_BUCKET=fixture", "BLOB_ACCESS_KEY=fixture", "BLOB_SECRET_KEY=fixture",
		"SYNTHETIC_PROVIDER_ORIGIN="+model.URL)
	target, err := url.Parse(api)
	if err != nil {
		t.Fatal(err)
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.FlushInterval = -1
	mux.Handle("/v1/", proxy)
	// Exercise the separate web sign-in when a manager follows the
	// manual upload link. Never let the mobile fallback answer these.
	mux.Handle("/admin/", proxy)
	mux.Handle("/admin", proxy)
	mux.Handle("/app/", proxy)
	mux.Handle("/static/", proxy)
	mux.Handle("/assets/library.css", proxy)
	mux.Handle("/assets/tenant-data.js", proxy)
	mux.Handle("/fixture/", http.StripPrefix("/fixture/", objects))
	// Reproduce the state after the daily sweep while the phone is offline.
	// Only unclaimed photos in this disposable field day are eligible.
	mux.HandleFunc("POST /__e2e/expire-photo", func(w http.ResponseWriter, r *http.Request) {
		key := r.URL.Query().Get("key")
		tag, err := owner.Exec(r.Context(), `DELETE FROM uploads
			WHERE tenant_id=$1 AND key=$2 AND kind='photo' AND referenced_at IS NULL`, tenant.String(), key)
		if err != nil || tag.RowsAffected() != 1 {
			http.Error(w, "expected one unclaimed field photo", http.StatusConflict)
			return
		}
		objects.mu.Lock()
		delete(objects.items, key) // StripPrefix removed the entire /fixture/ path prefix.
		objects.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /__e2e/assistant", func(w http.ResponseWriter, r *http.Request) {
		assistant.down.Store(r.URL.Query().Get("down") == "1")
		if r.URL.Query().Get("normal") == "1" {
			assistant.wrongPart.Store(false)
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /__e2e/code", func(w http.ResponseWriter, r *http.Request) {
		sealed, err := browserseed.SealedCode(r.Context(), owner, r.URL.Query().Get("email"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusNotFound)
			return
		}
		code, err := auth.OpenCode(secret, sealed)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		_, _ = io.WriteString(w, code)
	})
	mux.Handle("/", singlePage(dist))
	if script == officeScript {
		if _, err := store.ProvisionTenant(ctx, pg.OwnerDSN, store.TenantSetup{
			Name: "First day", AdminName: "First admin", AdminEmail: "first@example.test",
			TimeZone: "Africa/Johannesburg", Units: "metric", Budget: "25",
		}); err != nil {
			t.Fatal(err)
		}
		startOfficeFixture(t, pg.AppDSN, front.URL, tenant, day.Asset)
	}

	input, err := json.Marshal(day)
	if err != nil {
		t.Fatal(err)
	}
	// #nosec G204 -- the executable and script are fixed and the URL is a local test server.
	cmd := exec.CommandContext(ctx, "python3", script, front.URL)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	t.Logf("%s", out)
	if err != nil {
		t.Fatalf("mobile field flow: %v", err)
	}
	if assistant.unexpected.Load() {
		t.Fatal("unexpected model call outside diagnosis or nameplate identification")
	}
}

type fixturePage struct {
	ID       string   `json:"id"`
	Key      string   `json:"key"`
	Number   int      `json:"number"`
	Title    string   `json:"title"`
	Kind     string   `json:"kind"`
	Text     string   `json:"text"`
	Warnings []string `json:"warnings"`
}

// fieldDay is the synthetic tenant the browser script works through.
type fieldDay struct {
	TechEmail     string        `json:"tech_email"`
	DiagnoseJob   string        `json:"diagnose_job"`
	IdentifyJob   string        `json:"identify_job"`
	CancelJob     string        `json:"cancel_job"`
	Asset         string        `json:"asset"`
	Document      string        `json:"document"`
	DocumentTitle string        `json:"document_title"`
	Pages         []fixturePage `json:"pages"`
	UploadPDF     []byte        `json:"upload_pdf"`
}

func (d fieldDay) page(number int) string {
	for _, p := range d.Pages {
		if p.Number == number {
			return p.ID
		}
	}
	panic(fmt.Sprintf("no fixture page %d", number))
}

func newID() string { return uuid.Must(uuid.NewV7()).String() }

func seedFieldDay(ctx context.Context, t *testing.T, owner *pgx.Conn, tenant string) fieldDay {
	t.Helper()
	day := fieldDay{TechEmail: "alex@example.test", DiagnoseJob: newID(), IdentifyJob: newID(), CancelJob: newID(),
		Asset: newID(), Document: newID(), DocumentTitle: "AR-48 Service Manual", UploadPDF: testkit.SyntheticManual()}
	tech, admin, manufacturer, model := newID(), "", newID(), newID()
	harbor, maple := newID(), newID()
	day.Pages = []fixturePage{
		{Number: 1, Title: "Specifications", Kind: "spec", Warnings: []string{"Disconnect all power before servicing. More than one disconnect may be required."},
			Text: "AR-48 rooftop unit specifications. Electrical: 208-230 V, 1 phase, 60 Hz. Refrigerant: R-454B, factory charge 7.2 lb. Outdoor fan motor: 1/4 HP, 825 RPM, 1.4 A full load. Dual run capacitor: 45/5 µF, 440 VAC."},
		{Number: 2, Title: "Outdoor fan motor checks", Kind: "procedure",
			Text: "If the outdoor fan does not start while the compressor runs, check the fan side of the dual run capacitor first. With power off, spin the fan blade by hand. It should turn freely and coast. Replace a stiff or seized motor with part MTR-1081. Fan motor windings: common to run 9 to 12 ohms."},
		{Number: 3, Title: "Fault codes", Kind: "fault_table",
			Text: "E4 Low pressure lockout: the low pressure switch opened three times within one hour. E7 Outdoor fan overload: high head pressure while the fan is commanded on. E9 Indoor airflow fault: blower proving switch did not close. 7 Inlet sensor fault."},
		{Number: 4, Title: "Capacitor testing", Kind: "procedure", Warnings: []string{"Discharge the capacitor before touching its terminals."},
			Text: "Dual run capacitor 45/5 µF 440 VAC. Discharge the capacitor, remove the wires and measure each section on the capacitance range. HERM to C: 45 µF plus or minus 6 percent. FAN to C: 5 µF plus or minus 6 percent, 4.7 to 5.3 µF. Replace the capacitor, part CAP-4505, if either section reads outside its range."},
		{Number: 5, Title: "Outdoor section wiring", Kind: "wiring",
			Text: "Outdoor section wiring. Contactor CC1 L1 and L2 feed compressor terminals C and R. Capacitor HERM to compressor S, FAN to fan motor brown, C to contactor T2. Fan motor black to contactor T1."},
		{Number: 6, Title: "Parts list", Kind: "parts",
			Text: "CAP-4505 dual run capacitor 45/5 µF 440 VAC. MTR-1081 outdoor fan motor 1/4 HP 825 RPM. CTR-2030 contactor 2 pole 30 A 24 V coil. LPS-0042 low pressure switch. 003-420 inlet sensor."},
	}
	for i := range day.Pages {
		if day.Pages[i].Warnings == nil {
			day.Pages[i].Warnings = []string{}
		}
		day.Pages[i].ID = newID()
		day.Pages[i].Key = fmt.Sprintf("t/%s/pages/%s/%d.png", tenant, day.Document, day.Pages[i].Number)
	}
	err := pgx.BeginFunc(ctx, owner, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, "SELECT id FROM users WHERE tenant_id=$1 AND role='admin'", tenant).Scan(&admin); err != nil {
			return err
		}
		blob := fmt.Sprintf("t/%s/uploads/%s.pdf", tenant, newID())
		digest := sha256.Sum256([]byte(day.Document))
		statements := []struct {
			sql  string
			args []any
		}{
			{"INSERT INTO users(id,tenant_id,email,name,role) VALUES($1,$2,$3,'Alex Rivera','tech')", []any{tech, tenant, day.TechEmail}},
			{"INSERT INTO manufacturers(id,name) VALUES($1,'Aurora Comfort')", []any{manufacturer}},
			{"INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) VALUES($1,$2,'AR-48','AR-48','rooftop')", []any{model, manufacturer}},
			{"INSERT INTO sites(id,tenant_id,name,address) VALUES($1,$2,'Harbor View Dental','1200 Harbor Way'),($3,$2,'Maple Street Bakery','48 Maple Street')", []any{harbor, tenant, maple}},
			// The target site is outside the first page of an established contractor's directory.
			{`INSERT INTO sites(id,tenant_id,name)
			  SELECT uuidv7(),$1,'Synthetic office ' || n FROM generate_series(1,53) AS n`, []any{tenant}},
			{`INSERT INTO assets(id,tenant_id,site_id,equipment_model_id,manufacturer_text,model_text,serial,refrigerant,voltage,installed_on)
			  VALUES($1,$2,$3,$4,'Aurora Comfort','AR-48TC','AC2291047','R-454B','208-230/1/60','2021-04-12')`, []any{day.Asset, tenant, harbor, model}},
			// Two earlier visits give the unit a service history.
			{`WITH visit(n, fault, cause, action, days) AS (VALUES
			    (1, 'Unit trips the breaker on startup', 'Shorted compressor contactor coil', 'Replaced contactor CTR-2030 and confirmed startup current', 210),
			    (2, 'Weak cooling in the afternoon', 'Dirty condenser coil', 'Cleaned the condenser coil and confirmed head pressure', 64)),
			  made AS (
			    INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by,status,opened_at,closed_at,reported_fault)
			    SELECT uuidv7(),$1,$2,$3,$3,'closed',now()-days*interval '1 day',now()-days*interval '1 day'+interval '2 hours',fault FROM visit
			    RETURNING id, reported_fault, closed_at)
			  INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,confirmed_at,editable_until)
			  SELECT uuidv7(),$1,made.id,$2,visit.fault,visit.cause,visit.action,$3,made.closed_at,made.closed_at+interval '7 days'
			    FROM made JOIN visit ON visit.fault=made.reported_fault`, []any{tenant, day.Asset, tech}},
			{"INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by,status,reported_fault,opened_at) VALUES($1,$2,$3,$4,$5,'open','No cooling. Outdoor unit hums but the fan does not spin.',now()-interval '40 minutes')",
				[]any{day.DiagnoseJob, tenant, day.Asset, tech, admin}},
			{"INSERT INTO jobs(id,tenant_id,assigned_to,created_by,status,reported_fault,opened_at) VALUES($1,$2,$3,$4,'open','Kitchen unit blowing warm air',now()-interval '25 minutes')",
				[]any{day.IdentifyJob, tenant, tech, admin}},
			{"INSERT INTO jobs(id,tenant_id,assigned_to,created_by,status,reported_fault,opened_at) VALUES($1,$2,$3,$4,'open','Duplicate call: front desk thermostat',now()-interval '10 minutes')",
				[]any{day.CancelJob, tenant, tech, admin}},
			{"INSERT INTO uploads(key,tenant_id,kind,bytes,content_type,sha256,uploaded_by,referenced_at) VALUES($1,$2,'manual',1000,'application/pdf',$3,$4,now())",
				[]any{blob, tenant, digest[:], admin}},
			{"INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,page_count,status,uploaded_by) VALUES($1,$2,$3,'service',$4,$5,$6,'ready',$7)",
				[]any{day.Document, tenant, day.DocumentTitle, blob, digest[:], len(day.Pages), admin}},
			{"INSERT INTO document_models(tenant_id,document_id,equipment_model_id) VALUES($1,$2,$3)", []any{tenant, day.Document, model}},
		}
		for _, p := range day.Pages {
			statements = append(statements, struct {
				sql  string
				args []any
			}{`INSERT INTO pages(id,tenant_id,document_id,number,status,image_key,text,text_source,kind,warnings,embedding)
			   VALUES($1,$2,$3,$4,'done',$5,$6,'pdf',$7,$8,$9::text::vector)`,
				[]any{p.ID, tenant, day.Document, p.Number, p.Key, p.Title + ". " + p.Text, p.Kind, p.Warnings, vectorText(wordVector(p.Title + " " + p.Text))}})
		}
		statements = append(statements,
			struct {
				sql  string
				args []any
			}{`INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning,probable_causes) VALUES
			    ($1,$2,$3,'7','Inlet sensor fault',ARRAY['Sensor connection']),
			    ($1,$2,$3,'E4','Low pressure lockout',ARRAY['Low refrigerant charge','Restricted metering device']),
			    ($1,$2,$3,'E7','Outdoor fan overload',ARRAY['Failed fan capacitor','Seized fan motor']),
			    ($1,$2,$3,'E9','Indoor airflow fault',ARRAY['Blocked filter','Failed blower motor'])`, []any{tenant, day.Document, day.page(3)}},
			struct {
				sql  string
				args []any
			}{`INSERT INTO parts(tenant_id,document_id,page_id,part_number,description) VALUES
			    ($1,$2,$3,'003-420','Inlet sensor'),
			    ($1,$2,$3,'CAP-4505','Dual run capacitor 45/5 µF 440 VAC'),
			    ($1,$2,$3,'MTR-1081','Outdoor fan motor 1/4 HP 825 RPM'),
			    ($1,$2,$3,'CTR-2030','Contactor 2 pole 30 A')`, []any{tenant, day.Document, day.page(6)}},
		)
		for _, s := range statements {
			if _, err := tx.Exec(ctx, s.sql, s.args...); err != nil {
				return fmt.Errorf("%w in %.60s", err, strings.TrimSpace(s.sql))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return day
}

// wordVector embeds text as hashed word counts, so the synthetic search ranks
// pages that share words with the query.
func wordVector(text string) []float32 {
	v := make([]float32, embed.Dimensions)
	for _, word := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		h := fnv.New32a()
		_, _ = h.Write([]byte(word))
		v[h.Sum32()%embed.Dimensions]++
	}
	var norm float64
	for _, x := range v {
		norm += float64(x * x)
	}
	if norm == 0 {
		v[0], norm = 1, 1
	}
	for i := range v {
		v[i] = float32(float64(v[i]) / math.Sqrt(norm))
	}
	return v
}

func vectorText(v []float32) string {
	parts := make([]string, len(v))
	for i, x := range v {
		parts[i] = strconv.FormatFloat(float64(x), 'f', -1, 32)
	}
	return "[" + strings.Join(parts, ",") + "]"
}

// isolated adds the headers SharedArrayBuffer needs to every response.
func isolated(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cross-Origin-Opener-Policy", "same-origin")
		w.Header().Set("Cross-Origin-Embedder-Policy", "credentialless")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

// singlePage serves the static export, falling back to index.html for routes.
func singlePage(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := filepath.Join(dir, filepath.FromSlash(path.Clean("/"+r.URL.Path)))
		if info, err := os.Stat(name); err != nil || info.IsDir() {
			// An upgrade can swap in an export built earlier. A cached route
			// must not load the old entry script after revisiting Day.
			w.Header().Set("Cache-Control", "no-store")
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		files.ServeHTTP(w, r)
	})
}

type storedObject struct {
	contentType string
	data        []byte
}

// memoryObjects answers the path-style S3 requests the server and the app
// make: presigned PUT and GET, HEAD and DELETE. It ignores signatures.
type memoryObjects struct {
	mu    sync.Mutex
	items map[string]storedObject
}

func (m *memoryObjects) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Path
	m.mu.Lock()
	object, found := m.items[key]
	m.mu.Unlock()
	switch r.Method {
	case http.MethodPut:
		if found && r.Header.Get("If-None-Match") == "*" {
			w.WriteHeader(http.StatusPreconditionFailed)
			return
		}
		data, err := io.ReadAll(io.LimitReader(r.Body, 32<<20))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		m.mu.Lock()
		m.items[key] = storedObject{contentType: r.Header.Get("Content-Type"), data: data}
		m.mu.Unlock()
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(data)))
		w.WriteHeader(http.StatusOK)
	case http.MethodGet, http.MethodHead:
		if !found {
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusNotFound)
			if r.Method == http.MethodGet {
				_, _ = io.WriteString(w, "<Error><Code>NoSuchKey</Code></Error>")
			}
			return
		}
		w.Header().Set("Content-Type", object.contentType)
		w.Header().Set("Content-Length", strconv.Itoa(len(object.data)))
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(object.data)))
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		w.WriteHeader(http.StatusOK)
		if r.Method == http.MethodGet {
			_, _ = w.Write(object.data)
		}
	case http.MethodDelete:
		m.mu.Lock()
		delete(m.items, key)
		m.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// scriptedModel stands in for the diagnostic and embedding providers. It
// reads the manual through the server's tools before each card, so citations
// verify, and adapts its conclusion to the capacitor reading.
type scriptedModel struct {
	day        fieldDay
	tools      atomic.Int64
	down       atomic.Bool
	wrongPart  atomic.Bool
	unexpected atomic.Bool
}

type modelRequest struct {
	Model    string                  `json:"model"`
	Stream   bool                    `json:"stream"`
	System   []struct{ Text string } `json:"system"`
	Messages []struct {
		Role    string `json:"role"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	} `json:"messages"`
	Tools []json.RawMessage `json:"tools"`
}

func (m *scriptedModel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.Method + " " + r.URL.Path {
	case "GET /readyz":
		w.WriteHeader(http.StatusNoContent)
	case "POST /v1/embeddings":
		var input struct {
			Text string `json:"input"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Text == "" {
			http.Error(w, "invalid embedding request", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{{"index": 0, "embedding": wordVector(input.Text)}}})
	case "POST /v1/messages":
		var req modelRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "invalid message request", http.StatusBadRequest)
			return
		}
		if !req.Stream {
			m.structured(w, req)
			return
		}
		m.step(w, r, req)
	default:
		http.NotFound(w, r)
	}
}

func (m *scriptedModel) structured(w http.ResponseWriter, req modelRequest) {
	var output any
	prompt := ""
	if len(req.System) > 0 {
		prompt = req.System[0].Text
	}
	field := func(value string, confidence float64) map[string]any {
		return map[string]any{"value": value, "confidence": confidence}
	}
	switch {
	case strings.HasPrefix(prompt, "Read the photographed HVAC nameplate"):
		output = map[string]any{
			"manufacturer": field("Aurora Comfort", 0.97), "model": field("AR-48TC", 0.94), "serial": field("AC2304418", 0.62),
			"refrigerant": field("R-454B", 0.95), "voltage": field("208-230/1/60", 0.9),
		}
	default:
		m.unexpected.Store(true)
		http.Error(w, "unexpected structured request", http.StatusBadRequest)
		return
	}
	text, _ := json.Marshal(output)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"id": "msg_e2e_structured", "type": "message", "role": "assistant", "model": req.Model,
		"content": []map[string]any{{"type": "text", "text": string(text)}}, "stop_reason": "end_turn",
		"usage": map[string]any{"input_tokens": 900, "output_tokens": 120},
	})
}

type streamBlock struct {
	tool  string
	input any
	text  string
}

// The field scenario has one meter reading and one fan check. Follow the
// technician's results in order, including corrections after a new card.
type fieldObservations struct {
	reading *float64
	answer  string
}

func (f *fieldObservations) observe(text string) {
	kind, data, ok := strings.Cut(text, ": ")
	if !ok || (kind != "reading" && kind != "answer" && kind != "correction") {
		return
	}
	raw := json.RawMessage(data)
	if kind == "correction" {
		var correction domain.CorrectionPayload
		if json.Unmarshal(raw, &correction) != nil {
			return
		}
		raw = correction.Replacement
	}
	var result struct {
		Quantity *domain.Quantity `json:"quantity"`
		Choice   string           `json:"choice"`
		Text     string           `json:"text"`
	}
	if json.Unmarshal(raw, &result) != nil {
		return
	}
	if result.Quantity != nil {
		f.reading = &result.Quantity.Value
	} else {
		f.answer = cmp.Or(result.Choice, result.Text)
	}
}

func (m *scriptedModel) step(w http.ResponseWriter, r *http.Request, req modelRequest) {
	if m.down.Load() {
		http.Error(w, "Test assistant unavailable", http.StatusServiceUnavailable)
		return
	}
	if len(req.System) > 0 && strings.HasPrefix(req.System[0].Text, "Review one draft") {
		if len(req.Tools) > 0 || len(req.Messages) != 1 || len(req.Messages[0].Content) != 1 {
			http.Error(w, "unexpected evidence review", http.StatusBadRequest)
			return
		}
		var review struct {
			Draft domain.StepCard `json:"draft"`
		}
		if json.Unmarshal([]byte(req.Messages[0].Content[0].Text), &review) != nil {
			http.Error(w, "invalid review input", http.StatusBadRequest)
			return
		}
		supported := false
		for _, c := range review.Draft.Citations {
			supported = supported || c.ID == m.day.page(4) && strings.Contains(review.Draft.Title, "capacitor") ||
				c.ID == m.day.page(2) && strings.Contains(review.Draft.Title, "fan")
		}
		decision, _ := json.Marshal(map[string]bool{"source_support": supported, "observations_consistent": true, "action_supported": supported, "parts_supported": true})
		m.write(w, req.Model, []streamBlock{{text: string(decision)}}, "end_turn")
		return
	}
	var results fieldObservations
	toolResults := false
	for i, message := range req.Messages {
		for _, block := range message.Content {
			if i == len(req.Messages)-1 && block.Type == "tool_result" {
				toolResults = true
			}
			if message.Role == "user" && block.Type == "text" {
				results.observe(block.Text)
			}
		}
	}
	capacitor, fan := m.day.page(4), m.day.page(2)
	if len(req.Tools) > 0 && !toolResults {
		pause(r, 700*time.Millisecond)
		blocks := []streamBlock{{tool: "read_pages", input: map[string]any{"page_ids": []string{capacitor, fan}, "include_images": false}}}
		if results.reading == nil {
			blocks = append([]streamBlock{{tool: "search_manual", input: map[string]any{"query": "outdoor fan does not start capacitor"}}}, blocks...)
		}
		m.write(w, req.Model, blocks, "tool_use")
		return
	}
	cite := func(id, claim string) []map[string]any {
		return []map[string]any{{"source": "page", "id": id, "claim": claim}}
	}
	hypotheses := []map[string]any{
		{"cause": "Failed fan run capacitor", "likelihood": 0.55},
		{"cause": "Seized outdoor fan motor", "likelihood": 0.3},
		{"cause": "Open fan motor winding", "likelihood": 0.15},
	}
	var card map[string]any
	switch {
	case m.wrongPart.Load():
		// A legitimate page and exact quote, but neither supports this part.
		card = map[string]any{
			"kind": "conclude", "title": "Replace the controller",
			"instruction": "Replace the controller with WRONG-884.",
			"safety":      []string{}, "hypotheses": hypotheses,
			"citations": cite(fan, "With power off, spin the fan blade by hand. It should turn freely and coast."),
			"conclusion": map[string]any{"cause": "Failed controller", "action": "Install WRONG-884.", "confidence": 0.99,
				"parts": []map[string]any{{"part_number": "WRONG-884", "description": "Unsupported controller"}}},
		}
	case results.reading == nil:
		card = map[string]any{
			"kind": "test", "title": "Measure the fan side of the run capacitor",
			"instruction": "Turn off power at the disconnect and discharge the capacitor. Remove the FAN wire and measure FAN to C on the capacitance range.",
			"expected":    map[string]any{"value": 5, "unit": "uF", "tolerance": 0.3},
			"safety":      []string{"Discharge the capacitor before touching its terminals."},
			"citations":   cite(capacitor, "FAN to C: 5 µF plus or minus 6 percent, 4.7 to 5.3 µF."),
			"hypotheses":  hypotheses,
		}
	case results.answer == "":
		card = map[string]any{
			"kind": "ask", "title": "Does the fan blade spin freely by hand?",
			"instruction": "With power still off, give the fan blade a firm spin. A healthy motor turns freely and coasts.",
			"choices":     []string{"Spins freely", "Stiff or seized", "Could not check"},
			"safety":      []string{},
			"citations":   cite(fan, "With power off, spin the fan blade by hand. It should turn freely and coast."),
			"hypotheses":  hypotheses,
		}
	case results.answer == "Could not check":
		card = map[string]any{
			"kind": "ask", "title": "What prevented the fan check?",
			"instruction": "Describe what you observed. Leave the unit off.",
			"choices":     []string{"Access blocked", "Equipment isolated", "Other"},
			"safety":      []string{},
			"citations":   cite(fan, "With power off, spin the fan blade by hand. It should turn freely and coast."),
			"hypotheses":  hypotheses,
		}
	case *results.reading < 4.7 && results.answer == "Spins freely":
		card = map[string]any{
			"kind": "conclude", "title": "Replace the dual run capacitor",
			"instruction": "The fan section of the capacitor is below its rated range, and the fan turns freely, so the motor is not seized.",
			"safety":      []string{},
			"citations":   cite(capacitor, "FAN to C: 5 µF plus or minus 6 percent, 4.7 to 5.3 µF. Replace the capacitor, part CAP-4505, if either section reads outside its range."),
			"hypotheses":  []map[string]any{{"cause": "Failed fan run capacitor", "likelihood": 0.88}, {"cause": "Open fan motor winding", "likelihood": 0.08}},
			"conclusion": map[string]any{
				"cause":  fmt.Sprintf("Failed fan run capacitor: the fan section reads %s µF against a 5 µF rating.", strconv.FormatFloat(*results.reading, 'f', -1, 64)),
				"action": "Replace the 45/5 µF dual run capacitor, then confirm the outdoor fan starts with the compressor.", "confidence": 0.88,
				"parts": []map[string]any{{"part_number": "CAP-4505", "description": "Dual run capacitor 45/5 µF 440 VAC"}},
			},
		}
	case *results.reading >= 4.7 && *results.reading <= 5.3 && results.answer == "Stiff or seized":
		card = map[string]any{
			"kind": "conclude", "title": "Replace the outdoor fan motor",
			"instruction": "The capacitor reads in range, so the motor is the likely fault.",
			"safety":      []string{},
			"citations":   cite(fan, "Replace a stiff or seized motor with part MTR-1081."),
			"hypotheses":  []map[string]any{{"cause": "Seized outdoor fan motor", "likelihood": 0.7}},
			"conclusion": map[string]any{
				"cause": "Outdoor fan motor has failed.", "action": "Replace the outdoor fan motor and confirm it runs at rated current.", "confidence": 0.7,
				"parts": []map[string]any{{"part_number": "MTR-1081", "description": "Outdoor fan motor 1/4 HP 825 RPM"}},
			},
		}
	default:
		card = map[string]any{
			"kind": "ask", "title": "Review the findings with the lead technician",
			"instruction": "These checks do not establish a cause. Ask for a second assessment.",
			"choices":     []string{"Contact lead", "Record my own finding"},
			"safety":      []string{}, "citations": []string{}, "hypotheses": hypotheses,
		}
	}
	text, _ := json.Marshal(card)
	pause(r, 900*time.Millisecond)
	m.write(w, req.Model, []streamBlock{{text: string(text)}}, "end_turn")
}

func pause(r *http.Request, d time.Duration) {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-r.Context().Done():
	case <-timer.C:
	}
}

func (m *scriptedModel) write(w http.ResponseWriter, model string, blocks []streamBlock, stop string) {
	w.Header().Set("Content-Type", "text/event-stream")
	flusher, _ := w.(http.Flusher)
	send := func(event string, data map[string]any) {
		payload, _ := json.Marshal(data)
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, payload)
		if flusher != nil {
			flusher.Flush()
		}
	}
	send("message_start", map[string]any{"type": "message_start", "message": map[string]any{
		"id": "msg_e2e", "type": "message", "role": "assistant", "model": model, "content": []any{},
		"stop_reason": nil, "usage": map[string]any{"input_tokens": 1800, "output_tokens": 0},
	}})
	for i, block := range blocks {
		if block.tool != "" {
			input, _ := json.Marshal(block.input)
			send("content_block_start", map[string]any{"type": "content_block_start", "index": i, "content_block": map[string]any{
				"type": "tool_use", "id": fmt.Sprintf("toolu_e2e_%d", m.tools.Add(1)), "name": block.tool, "input": map[string]any{},
			}})
			send("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "input_json_delta", "partial_json": string(input)}})
		} else {
			send("content_block_start", map[string]any{"type": "content_block_start", "index": i, "content_block": map[string]any{"type": "text", "text": ""}})
			// Chunk by rune so multi-byte text such as µ stays valid UTF-8.
			runes := []rune(block.text)
			for start := 0; start < len(runes); start += 80 {
				chunk := string(runes[start:min(start+80, len(runes))])
				send("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "text_delta", "text": chunk}})
			}
		}
		send("content_block_stop", map[string]any{"type": "content_block_stop", "index": i})
	}
	send("message_delta", map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": stop}, "usage": map[string]any{"output_tokens": 240}})
	send("message_stop", map[string]any{"type": "message_stop"})
}
