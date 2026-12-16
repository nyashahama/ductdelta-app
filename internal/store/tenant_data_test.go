package store_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
	"github.com/riverqueue/river"
)

func TestTenantDataHTTP(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	tenant, user, other := uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO tenants(id,name,time_zone) VALUES ($1,'Synthetic tenant','Africa/Johannesburg'),($2,'Foreign tenant','UTC')`, tenant, other)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,email,name,role) VALUES ($1,$2,'admin@example.test','Synthetic admin','admin')`, user, tenant)
	runSQL(t, ctx, owner, `INSERT INTO manual_contacts(tenant_id,user_id) VALUES($1,$2)`, tenant, user)
	runSQL(t, ctx, owner, `INSERT INTO sites(id,tenant_id,name) VALUES(uuidv7(),$1,'Foreign site excluded from export')`, other)
	tenantID, _ := domain.ParseTenantID(tenant)
	userID, _ := domain.ParseUserID(user)
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	workers := river.NewWorkers()
	if err := river.AddWorkerSafely(workers, &tenantDataEmailProbe{}); err != nil {
		t.Fatal(err)
	}
	queue, err := store.NewJobClient(pool, &river.Config{Workers: workers, Queues: map[string]river.QueueConfig{"data": {MaxWorkers: 2}}, FetchPollInterval: 10 * time.Millisecond, FetchCooldown: 5 * time.Millisecond, RetryPolicy: immediateLibraryRetry{}})
	if err != nil {
		t.Fatal(err)
	}
	objects := &tenantDataObjects{data: make(map[string]dataObject)}
	objects.failFirstReport.Store(true)
	repo := store.NewTenantData(pool, queue)
	worker := app.NewTenantDataWorker(repo, objects)
	if _, err := jobs.RegisterTenantDataWorkers(workers, worker); err != nil {
		t.Fatal(err)
	}
	if err := queue.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		c, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := queue.Stop(c); err != nil {
			t.Error(err)
		}
	})

	mux := http.NewServeMux()
	credentials, err := auth.NewCredentials(bytes.Repeat([]byte("z"), 32))
	if err != nil {
		t.Fatal(err)
	}
	service := app.NewTenantData(repo, objects)
	web.RegisterTenantData(mux, service, func(r *http.Request) (auth.Principal, error) {
		return auth.Principal{TenantID: tenantID, UserID: userID, Role: auth.Role(r.Header.Get("Role"))}, nil
	}, credentials)
	handler := web.Middleware(config.Config{}, slog.New(slog.DiscardHandler), mux)
	request := func(method, path, role string, body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Role", role)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}
	assertStatus := func(w *httptest.ResponseRecorder, want int) {
		t.Helper()
		if w.Code != want {
			t.Fatalf("status = %d, want %d: %s", w.Code, want, w.Body)
		}
	}
	await := func(label string, check func() bool) {
		t.Helper()
		expire := time.Now().Add(12 * time.Second)
		for !check() {
			if time.Now().After(expire) {
				var failures string
				_ = owner.QueryRow(ctx, "SELECT coalesce(string_agg(kind||':'||state||':'||coalesce(errors::text,''),E'\\n' ORDER BY id),'') FROM river.river_job").Scan(&failures)
				t.Fatalf("timed out waiting for %s\n%s", label, failures)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}

	importFile := func(kind, contents string) (string, func(string) domain.ImportRecord) {
		t.Helper()
		key := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by)
			VALUES($1,$2,'import','text/csv',$3,$4)`, key, tenant, len(contents), user)
		if err := objects.Put(ctx, key, "text/csv", []byte(contents)); err != nil {
			t.Fatal(err)
		}
		return key, func(mode string) domain.ImportRecord {
			t.Helper()
			id := uuidText(t, ctx, owner)
			body := map[string]string{"id": id, "kind": kind, "file_key": key, "mode": mode}
			accepted := request(http.MethodPost, "/v1/imports", "admin", body)
			assertStatus(accepted, 202)
			assertStatus(request(http.MethodPost, "/v1/imports", "admin", body), 202)
			assertRequestAudit(t, owner, tenant, user, "import_requested", "import", id, accepted)
			var result domain.ImportRecord
			await(kind+" "+mode, func() bool {
				w := request(http.MethodGet, "/v1/imports/"+id, "admin", nil)
				_ = json.Unmarshal(w.Body.Bytes(), &result)
				if result.Status == "failed" {
					t.Fatalf("import failed: %s", w.Body)
				}
				return result.Status == "done"
			})
			return result
		}
	}
	key, sites := importFile("sites", "external_ref,name,address\nsite-1,First Site,Harbour\nsite-2,,Missing Name\n")
	reject := map[string]string{"id": uuidText(t, ctx, owner), "kind": "sites", "file_key": key, "mode": "apply"}
	assertStatus(request(http.MethodPost, "/v1/imports", "tech", reject), 403)
	assertStatus(request(http.MethodGet, "/admin/imports", "tech", nil), 403)
	view := request(http.MethodGet, "/admin/imports", "admin", nil)
	assertStatus(view, 200)
	if !strings.Contains(view.Body.String(), "Run dry run") || !strings.Contains(view.Body.String(), "/assets/tenant-data.js") {
		t.Fatalf("imports page form not rendered: %s", view.Body)
	}
	for _, path := range []string{"/admin/imports/templates/sites", "/admin/imports/templates/assets", "/admin/imports/templates/jobs"} {
		if !strings.Contains(view.Body.String(), path) {
			t.Fatalf("cannot reach template %s from the import page", path)
		}
	}
	assertStatus(request(http.MethodPost, "/v1/imports", "admin", reject), 409)
	preview := sites("dry_run")
	if objects.reportAttempts.Load() != 2 {
		t.Fatalf("error report attempts = %d, want a transient failure and retry", objects.reportAttempts.Load())
	}
	if preview.RowsCreated == nil || *preview.RowsCreated != 1 || preview.RowsRejected == nil || *preview.RowsRejected != 1 || preview.ErrorReportURL == nil {
		t.Fatalf("preview = %+v", preview)
	}
	var count int
	if err := owner.QueryRow(ctx, "SELECT count(*) FROM sites WHERE tenant_id=$1", tenant).Scan(&count); err != nil || count != 0 {
		t.Fatalf("dry run changed site records: %d, %v", count, err)
	}
	report := "t/" + tenant + "/imports/" + preview.ID.String() + "_errors.csv"
	if raw := objects.contents(report); !bytes.Contains(raw, []byte("row_number,external_ref,name,address,error")) || !bytes.Contains(raw, []byte("Missing Name")) {
		t.Fatalf("wrong rejected CSV: %q", raw)
	}
	original := objects.contents(key)
	replacement := bytes.Replace(original, []byte("First Site"), []byte("Other Site"), 1)
	if err := objects.Put(ctx, key, "text/csv", replacement); err != nil {
		t.Fatal(err)
	}
	changedID := uuidText(t, ctx, owner)
	assertStatus(request(http.MethodPost, "/v1/imports", "admin", map[string]string{
		"id": changedID, "kind": "sites", "file_key": key, "mode": "apply",
	}), http.StatusAccepted)
	var changed domain.ImportRecord
	await("apply after the CSV changed", func() bool {
		w := request(http.MethodGet, "/v1/imports/"+changedID, "admin", nil)
		assertStatus(w, http.StatusOK)
		if err := json.Unmarshal(w.Body.Bytes(), &changed); err != nil {
			t.Fatal(err)
		}
		return changed.Status == "done" || changed.Status == "failed"
	})
	if err := owner.QueryRow(ctx, "SELECT count(*) FROM sites WHERE tenant_id=$1", tenant).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if changed.Status != "failed" || changed.FailureReason == nil || count != 0 {
		t.Fatalf("changed CSV after dry run: status=%s, failure=%v, sites written=%d", changed.Status, changed.FailureReason, count)
	}
	if err := objects.Put(ctx, key, "text/csv", original); err != nil {
		t.Fatal(err)
	}
	first := sites("apply")
	if first.RowsCreated == nil || *first.RowsCreated != 1 {
		t.Fatalf("site apply = %+v", first)
	}
	again := sites("apply")
	if again.RowsCreated == nil || *again.RowsCreated != 0 || again.RowsUpdated == nil || *again.RowsUpdated != 0 {
		t.Fatalf("site replay churn = %+v", again)
	}
	wrongReplay := map[string]string{"id": preview.ID.String(), "kind": "assets", "file_key": key, "mode": "dry_run"}
	assertStatus(request(http.MethodPost, "/v1/imports", "admin", wrongReplay), 409)
	_, changedSites := importFile("sites", "\ufeff\"external_ref\",name,address\nsite-1,First Site Updated,Harbour\n")
	updatedPreview := changedSites("dry_run")
	if updatedPreview.RowsUpdated == nil || *updatedPreview.RowsUpdated != 1 {
		t.Fatalf("site update preview = %+v", updatedPreview)
	}
	appliedUpdate := changedSites("apply")
	if appliedUpdate.RowsUpdated == nil || *appliedUpdate.RowsUpdated != 1 {
		t.Fatalf("site update apply = %+v", appliedUpdate)
	}
	_, assets := importFile("assets", "external_ref,site_external_ref,manufacturer,model,serial,refrigerant,installed_on\nasset-1,site-1,Synthetic,RTU,Serial-1,R-410A,2023-05-06\n")
	for _, mode := range []string{"dry_run", "apply"} {
		if got := assets(mode); got.RowsCreated == nil || *got.RowsCreated != 1 {
			t.Fatalf("assets %s = %+v", mode, got)
		}
	}
	// An external reference for the original unit was accidentally reused
	// for its replacement. A history import lands before the asset apply.
	const unitHeader = "external_ref,site_external_ref,manufacturer,model,serial\n"
	_, swap := importFile("assets", unitHeader+
		"asset-1,site-1,Synthetic,RTU,Serial-2\nasset-2,site-1,Synthetic,RTU,Serial-1\n")
	if got := swap("dry_run"); *got.RowsUpdated != 1 || *got.RowsCreated != 1 {
		t.Fatalf("before linking the unit: %+v", got)
	}
	_, jobsCSV := importFile("jobs", "external_ref,asset_external_ref,opened_at,closed_at,reported_fault,resolution_notes\njob-1,asset-1,2023-06-01,2023-06-02,No cooling,Repaired wiring\n")
	for _, mode := range []string{"dry_run", "apply"} {
		if got := jobsCSV(mode); got.RowsCreated == nil || *got.RowsCreated != 1 {
			t.Fatalf("jobs %s = %+v", mode, got)
		}
	}
	for _, mode := range []string{"apply", "dry_run", "apply"} {
		if got := swap(mode); *got.RowsRejected != 2 || *got.RowsUpdated != 0 || *got.RowsCreated != 0 {
			t.Fatalf("%s moved the history to another serial: rejected %d updated %d created %d", mode, *got.RowsRejected, *got.RowsUpdated, *got.RowsCreated)
		}
	}
	for _, nameplate := range []string{"Other,RTU,Serial-1", "Synthetic,NextModel,Serial-1", "Synthetic,RTU,"} {
		_, change := importFile("assets", unitHeader+"asset-1,site-1,"+nameplate+"\n")
		if got := change("dry_run"); *got.RowsRejected != 1 {
			t.Fatalf("overwrote %q with existing history: %+v", nameplate, got)
		}
	}
	var opened time.Time
	if err := owner.QueryRow(ctx, "SELECT opened_at FROM jobs WHERE external_ref='job-1' AND tenant_id=$1 AND source='import' AND status='closed'", tenant).Scan(&opened); err != nil ||
		!opened.Equal(time.Date(2023, 5, 31, 22, 0, 0, 0, time.UTC)) {
		t.Fatalf("tenant-zone historical job imported at %v, %v", opened, err)
	}

	tech := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,email,name,role,active,deactivated_at) VALUES
		($1,$2,'field@example.test','Field tech','tech',true,NULL),
		(uuidv7(),$2,'former@example.test','Left','tech',false,now()),
		(uuidv7(),$3,'outside@example.test','Other team','tech',true,NULL)`, tech, tenant, other)
	techID, _ := domain.ParseUserID(tech)
	day := func(id domain.UserID, want int) {
		t.Helper()
		list, err := app.NewField(store.NewField(pool)).Jobs(ctx, auth.Principal{TenantID: tenantID, UserID: id, Role: auth.Tech},
			domain.JobFilter{View: domain.JobDay, Active: true, Limit: 10})
		if err != nil || len(list) != want || want == 1 && (list[0].ExternalRef == nil || *list[0].ExternalRef != "WO-7" || list[0].Version != 1) {
			t.Fatalf("technician day = %+v, %v, want %d", list, err, want)
		}
	}
	const workHeader = "external_ref,asset_external_ref,opened_at,reported_fault,assigned_email\n"
	_, work := importFile("jobs", workHeader+
		"WO-7,asset-1,2026-06-01,No cooling,Field@example.test\n"+
		"WO-8,asset-1,2026-06-01,=1+1,outside@example.test\n"+
		"WO-9,asset-1,2026-06-01,No heat,former@example.test\n"+
		"WO-10,asset-1,2026-06-01,No heat,\n"+
		"WO-11,asset-1,2026-06-01,,field@example.test\n"+
		"WO-7,asset-1,2026-06-01,Duplicate,field@example.test\n"+
		"job-1,asset-1,2026-06-01,Do not reopen,field@example.test\n")
	for _, step := range []struct {
		mode             string
		created, visible int
	}{{"dry_run", 1, 0}, {"apply", 1, 1}, {"apply", 0, 1}} {
		got := work(step.mode)
		if *got.RowsCreated != step.created || *got.RowsUpdated != 0 || *got.RowsRejected != 6 {
			t.Fatalf("work %s created %d updated %d rejected %d", step.mode, *got.RowsCreated, *got.RowsUpdated, *got.RowsRejected)
		}
		rejected := string(objects.contents("t/" + tenant + "/imports/" + got.ID.String() + "_errors.csv"))
		if strings.Contains(rejected, ",=1+1,") || !strings.Contains(rejected, "'=1+1") || strings.Count(rejected, "active team member") != 2 {
			t.Fatalf("rejected work orders = %q", rejected)
		}
		day(techID, step.visible)
		day(userID, 0)
	}
	_, overwrite := importFile("jobs", workHeader+"WO-7,asset-1,2026-06-01,Duplicate,admin@example.test\n")
	for _, mode := range []string{"dry_run", "apply"} {
		if got := overwrite(mode); *got.RowsRejected != 1 {
			t.Fatalf("existing dispatch changed by %s", mode)
		}
		day(techID, 1)
	}

	runSQL(t, ctx, owner, `UPDATE sites SET create_fingerprint=decode(repeat('ab',32),'hex') WHERE tenant_id=$1`, tenant)
	runSQL(t, ctx, owner, `INSERT INTO manufacturers(name) VALUES('Export Synthetic')`)
	runSQL(t, ctx, owner, `INSERT INTO equipment_models(manufacturer_id,family,model_pattern,kind,contributed_by)
		SELECT id,'Own contribution','^OWN','other',$1::uuid FROM manufacturers WHERE name='Export Synthetic'
		UNION ALL SELECT id,'Foreign contribution','^FOR','other',$2::uuid FROM manufacturers WHERE name='Export Synthetic'
		UNION ALL SELECT id,'Operator entry','^OPR','other',NULL FROM manufacturers WHERE name='Export Synthetic'`, tenant, other)
	runSQL(t, ctx, owner, `INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,editable_until,create_fingerprint)
		SELECT uuidv7(),tenant_id,id,asset_id,'Synthetic symptom','Synthetic cause','Synthetic repair',$2,now(),decode(repeat('ab',32),'hex')
		FROM jobs WHERE tenant_id=$1 AND external_ref='job-1'`, tenant, user)
	runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,external_ref,source) VALUES(uuidv7(),$1,'EXCLUDED','import')", other)
	runSQL(t, ctx, owner, `INSERT INTO parts_used(tenant_id,fix_record_id,part_number,quantity) SELECT tenant_id,id,'CAP-TEST',2 FROM fix_records WHERE tenant_id=$1`, tenant)
	runSQL(t, ctx, owner, `INSERT INTO fix_reviews(tenant_id,fix_record_id,fix_version,reviewed_by,note,team_note,minutes)
		SELECT tenant_id,id,version,$2,'Private evidence','Coaching for field team',7 FROM fix_records WHERE tenant_id=$1`, tenant, user)
	runSQL(t, ctx, owner, `INSERT INTO job_reopenings(tenant_id,job_id,closed_version,actor_id,kind,reason)
		SELECT tenant_id,job_id,1,$2,'paperwork','Correct site paperwork' FROM fix_records WHERE tenant_id=$1`, tenant, user)
	// Dispatch previewed a closure before the technician recorded a visit.
	// A follow-up alone is field work, even without a diagnostic session.
	_, closeOrder := importFile("jobs", "external_ref,asset_external_ref,opened_at,closed_at,reported_fault\n"+
		"WO-7,asset-1,2026-06-01,2026-06-02,No cooling\n")
	if got := closeOrder("dry_run"); *got.RowsUpdated != 1 {
		t.Fatalf("untouched order: %+v", got)
	}
	field := app.NewField(store.NewField(pool))
	actor := auth.Principal{TenantID: tenantID, UserID: techID, Role: auth.Tech}
	assigned, err := field.Jobs(ctx, actor, domain.JobFilter{View: domain.JobDay, Active: true, Limit: 10})
	if err != nil || len(assigned) != 1 {
		t.Fatalf("before follow-up: %+v, %v", assigned, err)
	}
	planKey, _ := domain.ParseIdempotencyKey(uuidText(t, ctx, owner))
	action := domain.JobAction{ID: assigned[0].ID, Version: assigned[0].Version, Key: planKey}
	plan := domain.FollowUpInput{Result: "awaiting_part", Summary: "Temporary work", NextAction: "Order test fan", OwnerID: techID, UpdateBy: "2099-08-02"}
	if _, err := field.SaveFollowUp(ctx, actor, action, plan, "before-apply"); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"apply", "dry_run", "apply"} {
		if got := closeOrder(mode); *got.RowsRejected != 1 || *got.RowsUpdated != 0 {
			t.Fatalf("%s overwrote a follow-up: rejected %d, updated %d", mode, *got.RowsRejected, *got.RowsUpdated)
		}
	}
	if got := work("apply"); *got.RowsRejected != 6 || *got.RowsUpdated != 0 {
		t.Fatalf("unchanged order with follow-up: %+v", got)
	}
	runSQL(t, ctx, owner, "UPDATE fix_records SET service_result='restored',notes=$2 WHERE tenant_id=$1", tenant, " =1+1,\nVerification: ran normally")
	helpSession := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO sessions(id,tenant_id,job_id,started_by) SELECT $2,tenant_id,id,assigned_to FROM jobs WHERE tenant_id=$1 AND external_ref='WO-7'`, tenant, helpSession)
	runSQL(t, ctx, owner, `INSERT INTO lead_requests(id,tenant_id,session_id,requested_by,recipient_id,question)
    SELECT uuidv7(),tenant_id,id,started_by,$2,'Ask about the test fan' FROM sessions WHERE id=$1`, helpSession, user)
	t.Run("work order downloads", func(t *testing.T) {
		checkStatus := func(w *httptest.ResponseRecorder, want int) {
			t.Helper()
			if w.Code != want {
				t.Fatalf("status = %d, want %d: %s", w.Code, want, w.Body)
			}
		}
		const download = "/admin/exports/work-orders.csv"
		const template = "/admin/imports/templates/jobs"
		for _, role := range []string{"lead", "tech"} {
			checkStatus(request("GET", download, role, nil), http.StatusForbidden)
			checkStatus(request("GET", template, role, nil), http.StatusForbidden)
		}
		checkStatus(request("GET", template+"x", "admin", nil), http.StatusNotFound)
		const reversed = download + "?from=2026-01-01&through=2025-01-01"
		apiError := request("GET", reversed, "admin", nil)
		checkStatus(apiError, http.StatusBadRequest)
		if apiError.Header().Get("Content-Type") != "application/problem+json" {
			t.Fatal("lost structured error for CSV client")
		}
		r := httptest.NewRequest("GET", reversed, nil)
		r.Header.Set("Role", "admin")
		r.Header.Set("Accept", "text/html,application/xhtml+xml")
		browser := httptest.NewRecorder()
		handler.ServeHTTP(browser, r)
		checkStatus(browser, http.StatusBadRequest)
		if !strings.HasPrefix(browser.Header().Get("Content-Type"), "text/html") || browser.Header().Get("Content-Disposition") != "" {
			t.Fatalf("no form to correct dates: %v", browser.Header())
		}
		for _, part := range []string{`role="alert"`, `value="2026-01-01"`, `value="2025-01-01"`, `aria-describedby="work-dates-error"`, `action="` + download + `"`, "Download work orders CSV"} {
			if !strings.Contains(browser.Body.String(), part) {
				t.Errorf("missing %q from the date correction form", part)
			}
		}
		checkStatus(request("GET", download+"?from=no", "admin", nil), http.StatusBadRequest)
		read := func(path string, wantRows int) [][]string {
			t.Helper()
			w := request("GET", path, "admin", nil)
			checkStatus(w, http.StatusOK)
			if strings.Contains(w.Body.String(), "Private evidence") || strings.Contains(w.Body.String(), "Coaching for field team") {
				t.Fatal("service CSV included review notes")
			}
			if !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment;") ||
				!strings.HasPrefix(w.Header().Get("Content-Type"), "text/csv") || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
				t.Fatalf("missing download headers: %v", w.Header())
			}
			rows, err := csv.NewReader(w.Body).ReadAll()
			if err != nil || len(rows) != wantRows+1 {
				t.Fatalf("CSV rows = %q, %v", rows, err)
			}
			return rows
		}
		header := read(template, 0)[0]
		if strings.Join(header, ",") != "external_ref,asset_external_ref,opened_at,closed_at,reported_fault,resolution_notes,assigned_email" {
			t.Fatalf("template = %q", header)
		}
		summary := read(download, 2)
		if err := owner.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE tenant_id=$1 AND user_id=$2
			AND action='work_orders_exported' AND detail->>'rows'='2' AND request_id IS NOT NULL`, tenant, user).Scan(&count); err != nil || count != 1 {
			t.Fatalf("audited work order downloads = %d, %v", count, err)
		}
		if !strings.Contains(request("GET", "/admin/exports", "admin", nil).Body.String(), download) {
			t.Fatal("missing link to the report from data exports")
		}
		indexed := make(map[string]map[string]string)
		for _, row := range summary[1:] {
			item := make(map[string]string)
			for i, name := range summary[0] {
				item[name] = row[i]
			}
			indexed[item["external_ref"]] = item
		}
		open, closed := indexed["WO-7"], indexed["job-1"]
		if open["opened_at"] != "2026-06-01T00:00:00+02:00" || open["closed_at"] != "" || open["confirmed_at"] != "" ||
			closed["opened_at"] != "2023-06-01T00:00:00+02:00" || closed["closed_at"] != "2023-06-02T00:00:00+02:00" ||
			!strings.HasSuffix(closed["confirmed_at"], "+02:00") {
			t.Errorf("office export changed the imported calendar dates or zone: %q, %q, %q, %q",
				open["opened_at"], closed["opened_at"], closed["closed_at"], closed["confirmed_at"])
		}
		if open["next_action"] != "Order test fan" || closed["next_action"] != "" || open["assigned_email"] != "field@example.test" || open["status"] != "open" || open["action"] != "" ||
			closed["asset_external_ref"] != "asset-1" || closed["site"] != "First Site Updated" ||
			closed["root_cause"] != "Synthetic cause" || closed["action"] != "Synthetic repair" ||
			closed["service_result"] != "" || open["service_result"] != "" ||
			!strings.Contains(closed["parts_used"], "CAP-TEST") || closed["notes"] != "' =1+1,\nVerification: ran normally" {
			t.Fatalf("work orders = %q", summary)
		}
		read(download+"?from=2026-06-01&through=2026-06-01", 1)
		// The old report had no leading check. Only export the positive
		// claim once there is verification for it.
		runSQL(t, ctx, owner, "UPDATE fix_records SET notes=$2 WHERE tenant_id=$1", tenant, "Verification: ran normally")
		corrected := read(download+"?from=2023-06-01&through=2023-06-01", 1)
		if col := slices.Index(corrected[0], "service_result"); col < 0 || corrected[1][col] != "restored" {
			t.Fatalf("corrected result missing from work orders = %q", corrected)
		}
		read(download+"?through=2023-05-31", 0)
	})
	photo := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
	audio := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
	photoData, audioData := archiveMediaFixture(t)
	for _, item := range []struct {
		key, kind, mime string
		data            []byte
	}{
		{photo, "photo", "image/jpeg", photoData}, {audio, "audio", "audio/wav", audioData},
	} {
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,referenced_at)
			VALUES($1,$2,$3,$4,$5,$6,now())`, item.key, tenant, item.kind, item.mime, len(item.data), user)
		if err := objects.Put(ctx, item.key, item.mime, item.data); err != nil {
			t.Fatal(err)
		}
	}
	exportID := uuidText(t, ctx, owner)
	exportBody := map[string]string{"id": exportID}
	assertStatus(request(http.MethodPost, "/v1/exports", "lead", exportBody), 403)
	accepted := request(http.MethodPost, "/v1/exports", "admin", exportBody)
	assertStatus(accepted, 202)
	assertStatus(request(http.MethodPost, "/v1/exports", "admin", exportBody), 200)
	assertRequestAudit(t, owner, tenant, user, "export_requested", "export", exportID, accepted)
	var result domain.ExportRecord
	await("ready export", func() bool {
		w := request(http.MethodGet, "/v1/exports/"+exportID, "admin", nil)
		_ = json.Unmarshal(w.Body.Bytes(), &result)
		if result.Status == "failed" {
			t.Fatalf("export failed: %s", w.Body)
		}
		return result.Status == "ready"
	})
	html := request(http.MethodGet, "/admin/exports/"+exportID, "admin", nil)
	assertStatus(html, 200)
	if !strings.Contains(html.Body.String(), "Download archive") {
		t.Fatalf("ready export page omitted download: %s", html.Body)
	}
	if result.DownloadURL == nil || result.ExpiresAt == nil {
		t.Fatalf("missing ready export link: %+v", result)
	}
	archiveKey := "t/" + tenant + "/exports/" + exportID + ".tar.gz"
	archiveBytes := objects.contents(archiveKey)
	wantDigest := fmt.Sprintf("%x", sha256.Sum256(archiveBytes))
	var integrity struct {
		ArchiveSHA256 string `json:"archive_sha256"`
	}
	info := request(http.MethodGet, "/v1/exports/"+exportID, "admin", nil)
	if err := json.Unmarshal(info.Body.Bytes(), &integrity); err != nil || integrity.ArchiveSHA256 != wantDigest || !strings.Contains(html.Body.String(), wantDigest) {
		t.Fatal("API and download page must report the SHA-256 of the published compressed archive")
	}
	members := tenantArchive(t, archiveBytes, exportID)
	if !bytes.Contains(members["tables/manual_contacts.ndjson"], []byte(user)) {
		t.Fatal("admin archive missing manual owner")
	}
	if !bytes.Contains(members["tables/job_reopenings.ndjson"], []byte("Correct site paperwork")) {
		t.Fatal("admin archive missing reopening history")
	}
	if !bytes.Contains(members["tables/fix_reviews.ndjson"], []byte("Private evidence")) {
		t.Fatal("admin archive missing private review history")
	}
	if !bytes.Contains(members["tables/lead_requests.ndjson"], []byte("Ask about the test fan")) || !bytes.Contains(members["tables/job_follow_ups.ndjson"], []byte("Order test fan")) || !bytes.Contains(members["tables/sites.ndjson"], []byte("First Site")) ||
		bytes.Contains(members["tables/sites.ndjson"], []byte("Foreign site")) ||
		!bytes.Contains(members["tables/jobs.ndjson"], []byte("Repaired wiring")) ||
		!bytes.Contains(members["manifest.json"], []byte(`"file_count": 2`)) {
		t.Fatalf("unexpected archive rows or manifest: sites=%s jobs=%s manifest=%s", members["tables/sites.ndjson"], members["tables/jobs.ndjson"], members["manifest.json"])
	}
	if models := members["tables/equipment_models.ndjson"]; !bytes.Contains(models, []byte("Own contribution")) ||
		!bytes.Contains(models, []byte("Export Synthetic")) || bytes.Contains(models, []byte("Foreign contribution")) || bytes.Contains(models, []byte("Operator entry")) {
		t.Fatalf("exported catalogue contributions = %s", models)
	}
	if _, ok := members["tables/auth_sessions.ndjson"]; ok {
		t.Fatal("archive includes auth sessions")
	}
	for _, field := range []string{"rows_processed", "source_sha256", "asset_preview_rows", "asset_preview_completed"} {
		if bytes.Contains(members["tables/imports.ndjson"], []byte(`"`+field+`":`)) {
			t.Fatalf("export includes the internal import field %s", field)
		}
	}
	for _, name := range []string{"sites", "fix_records", "jobs", "assets"} {
		if bytes.Contains(members["tables/"+name+".ndjson"], []byte("create_fingerprint")) {
			t.Fatalf("internal create fingerprint leaked from %s", name)
		}
	}
	archivedPhoto := members["files/photos/"+strings.TrimPrefix(photo, "t/"+tenant+"/uploads/")]
	archivedAudio := members["files/audio/"+strings.TrimPrefix(audio, "t/"+tenant+"/uploads/")]
	for kind, data := range map[string][]byte{"photo": archivedPhoto, "audio": archivedAudio} {
		if len(data) == 0 || bytes.Contains(data, []byte("SYNTHETIC_PRIVATE_GPS")) {
			t.Fatalf("%s missing or leaked GPS metadata", kind)
		}
	}
	if _, err := jpeg.Decode(bytes.NewReader(archivedPhoto)); err != nil {
		t.Fatal(err)
	}
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM river.river_job WHERE kind='send_email' AND args->>'template'='export_ready'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("export notification jobs = %d, %v", count, err)
	}
	runSQL(t, ctx, owner, `UPDATE exports SET expires_at=now()-interval '1 second' WHERE id=$1`, exportID)
	before := request(http.MethodGet, "/v1/exports/"+exportID, "admin", nil)
	if json.Unmarshal(before.Body.Bytes(), &result) != nil || result.DownloadURL != nil {
		t.Fatalf("issued an expired download: %s", before.Body)
	}
	if err := worker.ExpireExports(ctx); err != nil {
		t.Fatal(err)
	}
	after := request(http.MethodGet, "/v1/exports/"+exportID, "admin", nil)
	if json.Unmarshal(after.Body.Bytes(), &result) != nil || result.Status != "expired" || objects.contents(archiveKey) != nil {
		t.Fatalf("archive expiry did not complete: %s", after.Body)
	}

	formID := uuidText(t, ctx, owner)
	form := httptest.NewRequest(http.MethodPost, "/admin/exports", strings.NewReader("export_id="+formID))
	form.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	form.Header.Set("Role", "admin")
	form.Header.Set("X-Request-ID", "synthetic-admin-export")
	receipt := httptest.NewRecorder()
	handler.ServeHTTP(receipt, form)
	assertStatus(receipt, http.StatusSeeOther)
	if receipt.Header().Get("Location") != "/admin/exports/"+formID || receipt.Header().Get("X-Request-ID") != "synthetic-admin-export" {
		t.Fatal("export form did not return its record location and request ID")
	}
	assertRequestAudit(t, owner, tenant, user, "export_requested", "export", formID, receipt)
}

func tenantArchive(t *testing.T, data []byte, id string) map[string][]byte {
	t.Helper()
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gz.Close() }()
	tarReader := tar.NewReader(gz)
	out := make(map[string][]byte)
	for {
		h, err := tarReader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		base := "ductdelta-export-" + id + "/"
		if !strings.HasPrefix(h.Name, base) {
			t.Fatalf("archive member %q was outside the export root", h.Name)
		}
		data, err := io.ReadAll(tarReader)
		if err != nil {
			t.Fatal(err)
		}
		out[strings.TrimPrefix(h.Name, base)] = data
	}
	return out
}

type dataObject struct {
	mime string
	data []byte
}
type tenantDataObjects struct {
	mu              sync.Mutex
	data            map[string]dataObject
	failFirstReport atomic.Bool
	reportAttempts  atomic.Int32
}

func (s *tenantDataObjects) contents(key string) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return bytes.Clone(s.data[key].data)
}
func (*tenantDataObjects) PresignPut(context.Context, string, blob.PutSpec, time.Duration) (blob.SignedPut, error) {
	return blob.SignedPut{}, nil
}
func (*tenantDataObjects) PresignGet(_ context.Context, key string, _ time.Duration) (string, error) {
	return "https://example.test/" + key, nil
}
func (s *tenantDataObjects) Head(_ context.Context, key string) (blob.Object, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	object, ok := s.data[key]
	if !ok {
		return blob.Object{}, blob.ErrNotFound
	}
	return blob.Object{ContentType: object.mime, Bytes: int64(len(object.data))}, nil
}
func (s *tenantDataObjects) Get(_ context.Context, key string) (io.ReadCloser, error) {
	data := s.contents(key)
	if data == nil {
		return nil, blob.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}
func (s *tenantDataObjects) Put(_ context.Context, key, mime string, data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data[key] = dataObject{mime: mime, data: bytes.Clone(data)}
	return nil
}
func (s *tenantDataObjects) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.data, key)
	return nil
}
func (s *tenantDataObjects) UploadStream(ctx context.Context, key, mime string, reader io.Reader) error {
	if mime == "text/csv" {
		s.reportAttempts.Add(1)
		if s.failFirstReport.Swap(false) {
			return errors.New("synthetic error report storage outage")
		}
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return fmt.Errorf("read upload: %w", err)
	}
	return s.Put(ctx, key, mime, data)
}

// The urgent queue stays stopped so the test checks enqueue behavior without sending email.
type tenantDataEmailProbe struct {
	river.WorkerDefaults[domain.EmailMessage]
}

func (*tenantDataEmailProbe) Work(context.Context, *river.Job[domain.EmailMessage]) error {
	return errors.New("email workers must remain stopped in this test")
}

func archiveMediaFixture(t *testing.T) ([]byte, []byte) {
	t.Helper()
	var original bytes.Buffer
	if err := jpeg.Encode(&original, image.NewRGBA(image.Rect(0, 0, 3, 2)), nil); err != nil {
		t.Fatal(err)
	}
	// JPEG comment segment containing a synthetic private-location marker.
	comment := []byte("SYNTHETIC_PRIVATE_GPS")
	photo := append([]byte{0xff, 0xd8, 0xff, 0xfe, 0, 23}, comment...)
	photo = append(photo, original.Bytes()[2:]...)
	var wav bytes.Buffer
	wav.WriteString("RIFF")
	wav.Write(make([]byte, 4))
	wav.WriteString("WAVE")
	chunk := func(kind string, data []byte) {
		wav.WriteString(kind)
		var size [4]byte
		binary.LittleEndian.PutUint32(size[:], uint32(len(data))) // #nosec G115 -- fixture chunks are a few bytes long.
		wav.Write(size[:])
		wav.Write(data)
		if len(data)%2 != 0 {
			wav.WriteByte(0)
		}
	}
	chunk("fmt ", []byte{1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x40, 0x1f, 0, 0, 1, 0, 8, 0})
	chunk("LIST", append([]byte("INFO"), comment...))
	chunk("data", []byte{32, 64, 96, 128})
	binary.LittleEndian.PutUint32(wav.Bytes()[4:8], uint32(wav.Len()-8)) // #nosec G115 -- fixed-size synthetic WAV.
	return photo, wav.Bytes()
}
