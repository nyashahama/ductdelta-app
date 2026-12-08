package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

// Run explicitly because this renders hundreds of real pages, builds an index,
// and needs the complete disposable PostgreSQL environment.
func TestManualIngest300Pages(t *testing.T) {
	if os.Getenv("DUCTDELTA_RUN_INGEST_SCALE") != "1" {
		t.Skip("set DUCTDELTA_RUN_INGEST_SCALE=1 to render 300 synthetic pages")
	}
	const pages = 300
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Minute)
	defer cancel()
	model := &libraryAnalyzer{}
	lines := []string{
		"Inspect the training unit exterior and review the installation checklist.",
		"Identify the model number and compare it with the label diagram below.",
		"Record any visible damage in the site log before checking the reference drawing.",
		"Example diagnostic table: E33 means inspect the simulated return air sensor.",
		"This synthetic fixture is for software testing and contains no customer data.",
	}
	ingestManual(t, ctx, scaleManualPDF(pages, lines), pages, model, model)
}

func ingestManual(t *testing.T, ctx context.Context, pdf []byte, pageCount int, analyzer jobs.PageAnalyzer, embedder jobs.PageEmbedder) *pgx.Conn {
	t.Helper()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	runSQL(t, ctx, owner, `INSERT INTO tenants(id,name) VALUES ($1,'Synthetic tenant')`, libraryTenant)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,email,name,role) VALUES ($1,$2,'lead@example.test','Lead','lead')`, libraryLead, libraryTenant)
	runSQL(t, ctx, owner, `WITH m AS (INSERT INTO manufacturers(name) VALUES ('Synthetic') RETURNING id)
		INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) SELECT $1,id,'Synthetic','.*','rooftop' FROM m`, libraryModel)
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	objects := newScaleObjects(t)
	workers := river.NewWorkers()
	queue, err := store.NewJobClient(pool, &river.Config{Workers: workers, Queues: map[string]river.QueueConfig{
		"ingest": {MaxWorkers: 4}, "embed": {MaxWorkers: 4},
	}})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewLibraryStore(pool, queue)
	renderer := library.NewPDFium()
	defer func() { _ = renderer.Close() }()
	sources := jobs.NewManualSources()
	defer func() { _ = sources.Close() }()
	if err := jobs.RegisterLibraryWorkers(workers, jobs.LibraryWorkers{
		Repository: repo, Objects: objects, Renderer: renderer, Analyzer: analyzer, Embedder: embedder, ManualSources: sources,
	}); err != nil {
		t.Fatal(err)
	}
	api := app.NewLibrary(repo, objects)
	tenant, _ := domain.ParseTenantID(libraryTenant)
	lead, _ := domain.ParseUserID(libraryLead)
	who := auth.Principal{TenantID: tenant, UserID: lead, Role: auth.Lead}
	digest := sha256.Sum256(pdf)
	upload, err := api.Upload(ctx, who, app.UploadRequest{Kind: "manual", ContentType: "application/pdf", Bytes: int64(len(pdf)), SHA256: hex.EncodeToString(digest[:])})
	if err != nil {
		t.Fatal(err)
	}
	if err := objects.Put(ctx, upload.Key, "application/pdf", pdf); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, _, err := api.Register(ctx, who, domain.ManualInput{ID: libraryDoc1, Key: upload.Key, Title: "Synthetic training manual", Kind: "service", ModelIDs: []string{libraryModel}}, "synthetic-ingestion-measurement"); err != nil {
		t.Fatal(err)
	}
	registrationGETs, registrationBytes := objects.gets.Load(), objects.bytes.Load()
	if err := queue.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer func() {
		stop, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = queue.StopAndCancel(stop)
	}()
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	var done, indexed int
	var status string
	var readyTime time.Duration
	for {
		err := owner.QueryRow(ctx, `SELECT d.status,count(*) FILTER (WHERE p.status='done'),count(p.embedding)
			FROM documents d LEFT JOIN pages p ON p.document_id=d.id WHERE d.id=$1 GROUP BY d.status`, libraryDoc1).Scan(&status, &done, &indexed)
		if err != nil {
			t.Fatalf("manual progress: %v (status %s, %d rendered, %d embedded)", err, status, done, indexed)
		}
		if status == "failed" || status == "ready_with_gaps" {
			var lastError string
			_ = owner.QueryRow(ctx, `SELECT coalesce((SELECT errors::text FROM river.river_job WHERE kind IN ('ingest_document','process_page') AND array_length(errors,1)>0 ORDER BY id LIMIT 1),'')`).Scan(&lastError)
			t.Fatalf("manual %s with %d/%d rendered: %s", status, done, pageCount, lastError)
		}
		if status == "ready" && readyTime == 0 {
			readyTime = time.Since(start)
		}
		if status == "ready" && done == pageCount && indexed == pageCount {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatalf("ingest deadline: %v (status %s, %d rendered, %d embedded)", ctx.Err(), status, done, indexed)
		case <-tick.C:
		}
	}
	gets, read := objects.gets.Load()-registrationGETs, objects.bytes.Load()-registrationBytes
	t.Logf("pages=%d source_bytes=%d registration_gets=%d registration_bytes=%d worker_gets=%d worker_bytes=%d ready=%s all_indexed=%s", done, len(pdf), registrationGETs, registrationBytes, gets, read, readyTime, time.Since(start))
	if gets != 1 || read != int64(len(pdf)) || registrationGETs != 1 || registrationBytes != int64(len(pdf)) {
		t.Fatalf("unexpected object reads: registration %d/%d bytes, worker %d/%d bytes", registrationGETs, registrationBytes, gets, read)
	}
	return owner
}

type scaleObjects struct {
	blob.Store
	gets  atomic.Int64
	bytes atomic.Int64
}

func newScaleObjects(t *testing.T) *scaleObjects {
	t.Helper()
	endpoint := os.Getenv("DUCTDELTA_INGEST_SCALE_S3_URL")
	if endpoint == "" {
		return &scaleObjects{Store: &libraryObjects{data: make(map[string][]byte)}}
	}
	parsed, err := url.Parse(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	address, err := netip.ParseAddr(parsed.Hostname())
	if err != nil || !address.IsLoopback() {
		t.Fatal("the scale test requires a loopback S3 emulator")
	}
	client, err := blob.NewS3(blob.S3Config{Endpoint: endpoint, Region: "us-east-1", Bucket: "ductdelta-ingest-proof", AccessKey: "synthetic", SecretKey: "synthetic"})
	if err != nil {
		t.Fatal(err)
	}
	return &scaleObjects{Store: client}
}

func (s *scaleObjects) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	body, err := s.Store.Get(ctx, key)
	if err != nil || !strings.Contains(key, "/uploads/") {
		return body, err
	}
	s.gets.Add(1)
	return countedManualRead{body, &s.bytes}, nil
}

type countedManualRead struct {
	io.ReadCloser
	counter *atomic.Int64
}

func (r countedManualRead) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	r.counter.Add(int64(n))
	return n, err
}

func scaleManualPDF(count int, lines []string) []byte {
	return scaleManualPDFWithPixels(count, lines, func(page int, pixels []byte) {
		for i := range pixels {
			pixels[i] = byte(i/9 + page*3)
		}
	})
}

func scaleManualPDFWithPixels(count int, lines []string, fillPixels func(int, []byte)) []byte {
	var pdf bytes.Buffer
	fmt.Fprintln(&pdf, "%PDF-1.4")
	offsets := []int{0}
	object := func(body string) {
		offsets = append(offsets, pdf.Len())
		_, _ = fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", len(offsets)-1, body)
	}
	object("<< /Type /Catalog /Pages 2 0 R >>")
	var children strings.Builder
	for n := range count {
		_, _ = fmt.Fprintf(&children, "%d 0 R ", 4+3*n)
	}
	object(fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", children.String(), count))
	object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	pixels := make([]byte, 120*90*3)
	for n := range count {
		page := 4 + 3*n
		object(fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /I %d 0 R >> >> /Contents %d 0 R >>", page+2, page+1))
		var stream strings.Builder
		fmt.Fprintf(&stream, "BT /F1 17 Tf 40 730 Td (Synthetic service manual - page %d) Tj /F1 11 Tf\n", n+1)
		for _, line := range lines {
			_, _ = fmt.Fprintf(&stream, "0 -23 Td (%s) Tj\n", line)
		}
		stream.WriteString("ET 0.23 0.49 0.70 RG 42 510 450 40 re S q 250 0 0 188 42 315 cm /I Do Q")
		object(fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", stream.Len(), stream.String()))
		fillPixels(n, pixels)
		object(fmt.Sprintf("<< /Type /XObject /Subtype /Image /Width 120 /Height 90 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length %d >>\nstream\n%s\nendstream", len(pixels), pixels))
	}
	start := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(offsets))
	for _, offset := range offsets[1:] {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets), start)
	return pdf.Bytes()
}
