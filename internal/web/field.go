package web

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

//go:embed field.css
var fieldCSS string

//go:embed field.js
var fieldScript string

// FieldFeatures connects optional field surfaces to their application services.
type FieldFeatures struct {
	Assistant *app.FieldAssistant
	Diagnosis *app.Diagnosis
	Sessions  SessionNotifier
	Identity  *app.Identity
}

type fieldHandlers struct {
	features FieldFeatures
	service  *app.Field
	creds    *auth.Credentials
}

// RegisterField mounts the field-work API and its server-rendered pages.
func RegisterField(mux *http.ServeMux, service *app.Field, credentials *auth.Credentials, features ...FieldFeatures) {
	h := fieldHandlers{service: service, creds: credentials}
	if len(features) > 0 {
		h.features = features[0]
	}
	if h.features.Diagnosis != nil {
		h.registerDiagnosisPages(mux)
	}
	if h.features.Identity != nil {
		h.registerAdminUsers(mux)
	}
	h.registerCatalogueRoutes(mux)
	h.registerOfficeRoutes(mux)
	h.registerAssetRoutes(mux)
	h.registerFixRoutes(mux)
	mux.HandleFunc("GET /static/field.css", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = w.Write([]byte(fieldCSS))
	})
	mux.HandleFunc("GET /static/field.js", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = w.Write([]byte(fieldScript))
	})
	mux.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) {
		if err := requireBackOffice(r); err != nil {
			WriteProblem(w, r, err)
			return
		}
		actor := fieldActor(r)
		counts, err := h.service.OfficeOverview(r.Context(), actor)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		csrf := h.creds.CSRF(actor.SessionID.String())
		renderIdentityHTML(w, r, http.StatusOK, fieldPage("Office", csrf, true, officeHome(counts)))
	})
	h.registerFollowUps(mux)
	mux.HandleFunc("GET /v1/library/contact", h.manualContact)
	mux.HandleFunc("GET /v1/jobs", h.listJobs)
	mux.HandleFunc("POST /v1/jobs", h.createJob)
	mux.HandleFunc("GET /v1/jobs/{id}", h.getJob)
	mux.HandleFunc("PATCH /v1/jobs/{id}", h.patchJob)
	mux.HandleFunc("POST /v1/jobs/{id}/cancel", h.cancelJob)
	mux.HandleFunc("POST /v1/jobs/{id}/reopen", h.reopenJob)
	mux.HandleFunc("GET /app/jobs", h.jobsPage)
	mux.HandleFunc("POST /app/jobs", h.createJobPage)
	mux.HandleFunc("GET /app/jobs/{id}", h.jobDetailPage)
	mux.HandleFunc("POST /app/jobs/{id}/cancel", h.cancelJobPage)
	mux.HandleFunc("GET /admin/jobs", h.adminJobsPage)
	mux.HandleFunc("GET /admin/jobs/{id}", h.adminJobPage)
	mux.HandleFunc("POST /admin/jobs/{id}/reopen", h.reopenJobPage)
}

func fieldActor(r *http.Request) auth.Principal {
	session, _ := AuthenticatedSession(r.Context())
	return session.Principal
}

func makeFieldCursor(value any) *string {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	return &encoded
}

func readFieldCursor(query string, destination any) error {
	if query == "" {
		return nil
	}
	if len(query) > 200 {
		return domain.ErrBadRequest
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(query)
	if err != nil || json.Unmarshal(raw, destination) != nil {
		return domain.ErrBadRequest
	}
	return nil
}

func fieldPageLimit(r *http.Request) (int, error) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return 50, nil
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 1 || limit > 100 {
		return 0, domain.ErrBadRequest
	}
	return limit, nil
}
