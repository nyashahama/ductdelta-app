package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
	"github.com/pgvector/pgvector-go"
)

type benchmarkImages map[string][]byte

func (assets benchmarkImages) read(_ context.Context, who llm.StepIdentity, key string) (string, []byte, error) {
	data, ok := assets[key]
	if !ok || who.TenantID.IsZero() || who.UserID.IsZero() || !strings.HasPrefix(key, "t/"+who.TenantID.String()+"/pages/") {
		return "", nil, domain.ErrNotFound
	}
	return "image/png", data, nil
}

type benchEmbedder struct {
	provider interface {
		Embed(context.Context, string, string) ([]float32, error)
	}
	failure error
}

func (b *benchEmbedder) Embed(ctx context.Context, text, kind string) ([]float32, error) {
	vector, err := b.provider.Embed(ctx, text, kind)
	if err != nil && b.failure == nil {
		// Search retains its production full-text fallback, but the benchmark
		// must mark a case whose hybrid evaluation was incomplete.
		b.failure = err
	}
	return vector, err
}

// Reserve the full 32,000-token context of voyage-3-large at $0.18 per
// million tokens. Charge this bound for each HTTP attempt, including retries
// with uncertain billing, and retain the reservation until the run ends.
const voyageAttemptMicroUSD = 5760

var errVoyageBudget = errors.New("embedding benchmark reached its spending ceiling")

type voyageBudget struct {
	transport         http.RoundTripper
	ceiling, reserved int64
}

func (b *voyageBudget) RoundTrip(req *http.Request) (*http.Response, error) {
	if b.ceiling-b.reserved < voyageAttemptMicroUSD {
		_ = req.Body.Close()
		return nil, errVoyageBudget
	}
	b.reserved += voyageAttemptMicroUSD
	return b.transport.RoundTrip(req)
}

func newPrivateEmbedder() (*benchEmbedder, *voyageBudget, error) {
	limit, err := strconv.ParseFloat(os.Getenv("DUCTDELTA_BENCH_VOYAGE_MAX_USD"), 64)
	if err != nil || math.IsNaN(limit) || math.IsInf(limit, 0) || limit > 1000 || math.Floor(limit*1e6) < voyageAttemptMicroUSD {
		return nil, nil, errors.New("set DUCTDELTA_BENCH_VOYAGE_MAX_USD to an approved ceiling covering at least one embedding attempt")
	}
	budget := &voyageBudget{transport: http.DefaultTransport, ceiling: int64(math.Floor(limit * 1e6))}
	voyage, err := embed.NewVoyage("", os.Getenv("VOYAGE_API_KEY"), &http.Client{Transport: budget})
	if err != nil {
		return nil, nil, err
	}
	return &benchEmbedder{provider: voyage}, budget, nil
}

func (r *liveBench) seedPrivateCase(t *testing.T, s scenario, c privateCase, images benchmarkImages) liveBudgetJob {
	t.Helper()
	unit := r.seedJob(t, s, c.Nameplate)
	unit.private = true
	pageCount := map[string]int{}
	for _, page := range c.Pages {
		pageCount[page.Title] = max(pageCount[page.Title], page.Number)
	}
	documents := map[string]string{}
	for _, page := range c.Pages {
		doc := documents[page.Title]
		if doc == "" {
			doc = r.seedPrivateDocument(t, unit, page.Title, pageCount[page.Title])
			documents[page.Title] = doc
		}
		r.seedPrivatePage(t, unit, doc, page, images)
	}
	for _, fix := range c.PriorFixes {
		r.seedFix(t, unit, fix)
	}
	return r.snapshotSession(t, s, unit)
}

func (r *liveBench) seedPrivateDocument(t *testing.T, unit liveBudgetJob, title string, pageCount int) string {
	t.Helper()
	doc := r.id(t)
	key := fmt.Sprintf("t/%s/uploads/%s.pdf", r.tenant, r.id(t))
	// This placeholder upload is never read. The benchmark takes extracted
	// page text and optional rendered images as its ingestion boundary.
	digest := sha256.Sum256([]byte(doc))
	r.exec(t, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,sha256,uploaded_by,referenced_at)
		VALUES($1,$2,'manual','application/pdf',1,$3,$4,now())`, key, r.tenant, digest[:], r.user)
	r.exec(t, `INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,page_count,status,uploaded_by)
		VALUES($1,$2,$3,'service',$4,$5,$6,'ready',$7)`, doc, r.tenant, title, key, digest[:], pageCount, r.user)
	r.exec(t, `INSERT INTO document_models(tenant_id,document_id,equipment_model_id) VALUES($1,$2,$3)`, r.tenant, doc, unit.context.EquipmentModelID.String())
	return doc
}

func (r *liveBench) seedPrivatePage(t *testing.T, unit liveBudgetJob, doc string, source sourcePage, images benchmarkImages) {
	t.Helper()
	vector, err := r.embedder.Embed(t.Context(), source.text, embed.Document)
	if err != nil || len(vector) != embed.Dimensions {
		t.Fatal("private corpus document embedding failed before evaluation")
	}
	page := r.id(t)
	var key string
	if len(source.image) != 0 {
		key = domain.PageImageKey(r.tenant, doc, source.Number)
		images[key] = source.image
	}
	unit.aliases[source.ID], unit.evidence[page] = page, source.text
	warnings := append([]string{}, source.Warnings...)
	r.exec(t, `INSERT INTO pages(id,tenant_id,document_id,number,status,text,text_source,kind,image_key,warnings,embedding)
		VALUES($1,$2,$3,$4,'done',$5,'pdf',$6,$7,$8,$9)`, page, r.tenant, doc, source.Number, source.text, source.Kind, key, warnings, pgvector.NewVector(vector).String())
	for _, fault := range source.Faults {
		r.exec(t, `INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning,probable_causes)
			VALUES($1,$2,$3,$4,$5,$6)`, r.tenant, doc, page, fault.Code, fault.Meaning, append([]string{}, fault.ProbableCauses...))
	}
	for _, part := range source.Parts {
		r.exec(t, `INSERT INTO parts(tenant_id,document_id,page_id,part_number,description)
			VALUES($1,$2,$3,$4,$5)`, r.tenant, doc, page, part.Number, part.Description)
	}
}
