package web

import (
	_ "embed"
	"html/template"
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

var newManualTemplate = template.Must(template.New("new manual").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf-token" content="{{.CSRF}}"><title>Upload manual | DuctDelta</title>
<link rel="stylesheet" href="/assets/library.css"><script src="/static/manual-editor.js" defer></script>
</head>
<body><main><p><a href="/admin/documents">Manuals</a></p><h1>Upload manual</h1>
<noscript>JavaScript is required to verify and upload the PDF from this browser.</noscript>
<form data-new-manual>
<input type="hidden" name="id" value="{{.ID}}">
<label>PDF <input name="pdf" type="file" accept="application/pdf,.pdf" required></label>
<label>Title <input name="title" maxlength="300" required></label>
<label>Kind <select name="kind">{{range .Kinds}}<option value="{{.}}">{{.}}</option>{{end}}</select></label>
<fieldset data-catalogue-picker><legend>Equipment models</legend>
<a href="/admin/models">Manage the equipment catalogue</a>
<label>Find model <input type="search" data-model-search maxlength="100"></label>
<button type="button" data-find-models>Find models</button>
<div data-model-results></div><p role="status" data-model-status></p>
</fieldset>
<button type="submit">Upload and process</button>
<p role="status" data-upload-status></p>
</form></main></body></html>`))

var documentStatusTemplate = template.Must(template.New("manual status fragment").Parse(`<section id="manual-progress"
{{if or (eq .Status "uploaded") (eq .Status "processing")}}hx-get="/admin/documents/{{.ID}}/status" hx-trigger="every 5s" hx-swap="outerHTML"{{end}}>
<p role="status">{{if eq .Status "ready_with_gaps"}}Ready with gaps{{else}}{{.Status}}{{end}}</p>
<p>{{.PagesDone}} {{if eq .PagesDone 1}}page{{else}}pages{{end}} processed{{with .PageCount}} of {{.}}{{end}}</p>
{{if .FailureReason}}<p>{{.FailureReason}}</p>{{end}}
{{if .FailedPages}}<h2>Pages that need retry</h2><ul>{{range .FailedPages}}<li>Page {{.}}</li>{{end}}</ul>{{end}}
{{if or (eq .Status "failed") (eq .Status "ready_with_gaps")}}<p><a href="/admin/documents/{{.ID}}">Open manual actions</a></p>{{end}}
</section>`))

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
	handle("GET /admin/documents/new", func(w http.ResponseWriter, _ *http.Request, actor auth.Principal) error {
		return renderManualEditor(w, newManualTemplate, struct {
			CSRF, ID string
			Kinds    []string
		}{credentials.CSRF(actor.SessionID.String()), newFieldKey(), manualKinds})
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
		return renderManualEditor(w, documentStatusTemplate, doc)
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
		if err := service.Delete(r.Context(), actor, id); err != nil {
			return err
		}
		webIdentityRedirect(w, r, "/admin/documents")
		return nil
	})
}

func renderManualEditor(w http.ResponseWriter, tpl *template.Template, data any) error {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	return tpl.Execute(w, data)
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
