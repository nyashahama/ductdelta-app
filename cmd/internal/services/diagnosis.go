// Package services assembles the shared server and worker provider adapters.
package services

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
	"github.com/nyashahama/ductdelta-app/internal/providers/voice"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type Services struct {
	Library  *app.Library
	Objects  blob.ArchiveStore
	Embedder interface {
		Embed(context.Context, string, string) ([]float32, error)
	}
	FieldModel llm.FieldModel
	Analyzer   *llm.ManualAnalyzer
	Search     *library.Searcher
	Diagnosis  *app.Diagnosis
}

func New(ctx context.Context, cfg config.Config, log *slog.Logger, sessions *store.Sessions, pages *store.SearchStore, manuals *store.LibraryStore) (*Services, error) {
	var svc Services
	var err error
	if cfg.BlobEndpoint != "" || cfg.BlobBucket != "" || cfg.BlobAccessKey != "" || cfg.BlobSecretKey != "" {
		svc.Objects, err = blob.NewS3(blob.S3Config{Endpoint: cfg.BlobEndpoint, Region: cfg.BlobRegion, Bucket: cfg.BlobBucket, AccessKey: cfg.BlobAccessKey, SecretKey: cfg.BlobSecretKey})
		if err != nil {
			return nil, err
		}
	}
	svc.Library = app.NewLibrary(manuals, svc.Objects)
	anthropicKey, voyageKey := cfg.AnthropicAPIKey, cfg.VoyageAPIKey
	if cfg.SyntheticProviderOrigin != "" {
		anthropicKey, voyageKey = "synthetic-provider", "synthetic-provider"
	}
	if voyageKey != "" {
		svc.Embedder, err = embed.NewVoyage(cfg.SyntheticProviderOrigin, voyageKey, nil)
		if err != nil {
			return nil, err
		}
	}
	svc.Search = library.NewSearcher(pages, svc.Embedder)
	var engine *brain.Engine
	if anthropicKey != "" {
		var image llm.StepImage
		if svc.Objects != nil {
			image = evidenceImage(svc.Objects, svc.Library)
		}
		model, err := llm.NewAnthropicStepsAt(cfg.SyntheticProviderOrigin, anthropicKey, image)
		if err != nil {
			return nil, err
		}
		if cfg.AnthropicAPIKey != "" {
			svc.Analyzer, err = llm.NewManualAnalyzer("", cfg.AnthropicAPIKey, nil)
			if err != nil {
				return nil, err
			}
		}
		svc.FieldModel = model
		engine = brain.New(model, brain.NewRetrieval(sessions, svc.Search))
	}
	svc.Diagnosis = app.NewDiagnosisWithTenantLimit(sessions, engine, ctx, log, cfg.MaxConcurrentStepsPerTenant, svc.Library)
	if cfg.DeepgramAPIKey != "" {
		svc.Diagnosis.UseTranscriber(voice.NewDeepgram(cfg.DeepgramAPIKey))
	}
	return &svc, nil
}

// Image access is bound to the generation's persisted tenant and session owner.
func evidenceImage(objects blob.Store, manuals *app.Library) llm.StepImage {
	return func(ctx context.Context, actor llm.StepIdentity, key string) (string, []byte, error) {
		if actor.TenantID.IsZero() || actor.UserID.IsZero() || !strings.HasPrefix(key, "t/"+actor.TenantID.String()+"/") {
			return "", nil, domain.ErrNotFound
		}
		parts := strings.Split(key, "/")
		if len(parts) == 4 && parts[2] == "uploads" {
			// The reader also checks the recorded owner, digest, type and dimensions.
			p := auth.Principal{TenantID: actor.TenantID, UserID: actor.UserID, Role: auth.Tech}
			data, kind, err := manuals.ReadPhoto(ctx, p, domain.UploadKey(key))
			return kind, data, err
		}
		if len(parts) != 5 || parts[0] != "t" || parts[2] != "pages" || !strings.HasSuffix(parts[4], ".png") {
			return "", nil, errors.New("unsupported evidence image")
		}
		obj, err := objects.Get(ctx, key)
		if err != nil {
			return "", nil, err
		}
		defer func() { _ = obj.Close() }()
		const maxImage = 3_750_000
		data, err := io.ReadAll(io.LimitReader(obj, maxImage+1))
		if err != nil {
			return "", nil, err
		}
		if len(data) > maxImage || http.DetectContentType(data) != "image/png" {
			return "", nil, errors.New("invalid rendered manual image")
		}
		return "image/png", data, nil
	}
}
