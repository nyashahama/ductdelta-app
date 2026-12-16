package web

import (
	_ "embed"
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

var manualKinds = []string{"service", "install", "wiring", "controls", "parts", "other"}

//go:embed manual-editor.js
var manualEditorScript string

type manualProgressData struct {
	domain.Manual
	CanEdit bool
	CSRF    string
	Kinds   []string
	Models  []domain.EquipmentModel
}

func manualUploadURL(model domain.EquipmentModelID) string {
	return "/admin/documents/new?equipment_model_id=" + model.String()
}

func registerLibraryEditor(mux *http.ServeMux, service *app.Library,
	identify func(*http.Request) (auth.Principal, error), credentials *auth.Credentials) {
	mux.HandleFunc("GET /static/manual-editor.js", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = w.Write([]byte(manualEditorScript))
	})
	handle := func(pattern string, f func(http.ResponseWriter, *http.Request, auth.Principal) error) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			actor, err := identify(r)
			if err == nil {
				err = auth.Require(actor, auth.ManageDocuments, auth.Resource{TenantID: actor.TenantID})
			}
			if err == nil {
				err = f(w, r, actor)
			}
			if err != nil {
				WriteProblem(w, r, err)
			}
		})
	}
	handle("GET /admin/documents/new", func(w http.ResponseWriter, r *http.Request, actor auth.Principal) error {
		var selected domain.EquipmentModel
		if raw := r.URL.Query().Get("equipment_model_id"); raw != "" {
			model, err := domain.ParseEquipmentModelID(raw)
			if err != nil {
				return err
			}
			selected, err = service.UploadModel(r.Context(), actor, model)
			if err != nil {
				return err
			}
		}
		renderIdentityHTML(w, r, http.StatusOK, manualUploadView(credentials.CSRF(actor.SessionID.String()), newFieldKey(), manualKinds, selected))
		return nil
	})
	handle("GET /admin/documents/{id}/status", func(w http.ResponseWriter, r *http.Request, actor auth.Principal) error {
		id, err := domain.ParseDocumentID(r.PathValue("id"))
		if err != nil {
			return err
		}
		doc, err := service.Document(r.Context(), actor, id)
		if err != nil {
			return err
		}
		renderIdentityHTML(w, r, http.StatusOK, manualStatusFragment(doc, true, true))
		return nil
	})
	handle("POST /admin/documents/{id}", func(w http.ResponseWriter, r *http.Request, actor auth.Principal) error {
		id, key, err := manualEditorForm(r)
		if err != nil {
			return err
		}
		version, err := strconv.Atoi(r.PostForm.Get("version"))
		if err != nil || version < 1 {
			return domain.ErrBadRequest
		}
		title, kind := r.PostForm.Get("title"), r.PostForm.Get("kind")
		models := r.PostForm["equipment_model_ids"]
		patch := domain.ManualPatch{Title: &title, Kind: &kind, ModelIDs: &models}
		if _, err := service.Patch(r.Context(), actor, id, key, version, patch); err != nil {
			return err
		}
		webIdentityRedirect(w, r, "/admin/documents/"+id.String())
		return nil
	})
	handle("POST /admin/documents/{id}/retry", func(w http.ResponseWriter, r *http.Request, actor auth.Principal) error {
		id, key, err := manualEditorForm(r)
		if err != nil {
			return err
		}
		if _, err := service.Retry(r.Context(), actor, id, key); err != nil {
			return err
		}
		webIdentityRedirect(w, r, "/admin/documents/"+id.String())
		return nil
	})
	handle("POST /admin/documents/{id}/delete", func(w http.ResponseWriter, r *http.Request, actor auth.Principal) error {
		id, err := domain.ParseDocumentID(r.PathValue("id"))
		if err != nil {
			return err
		}
		if err := service.Delete(r.Context(), actor, id, requestID(r.Context())); err != nil {
			return err
		}
		webIdentityRedirect(w, r, "/admin/documents")
		return nil
	})
}

func manualEditorForm(r *http.Request) (domain.DocumentID, domain.IdempotencyKey, error) {
	id, err := domain.ParseDocumentID(r.PathValue("id"))
	if err != nil {
		return id, domain.IdempotencyKey{}, err
	}
	if err := r.ParseForm(); err != nil {
		return id, domain.IdempotencyKey{}, identityBodyError(err)
	}
	key, err := fieldKey(r.PostForm.Get("idempotency_key"))
	return id, key, err
}
