package web

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type libraryResponse struct {
	status int
	body   any
}

func RegisterLibrary(mux *http.ServeMux, service *app.Library, identify func(*http.Request) (auth.Principal, error), credentials ...*auth.Credentials) {
	var editor *auth.Credentials
	if len(credentials) > 0 {
		editor = credentials[0]
	}
	registerLibraryPages(mux, service, identify, editor)
	if editor != nil {
		registerLibraryEditor(mux, service, identify, editor)
	}
	handle := func(pattern string, fn func(http.ResponseWriter, *http.Request, auth.Principal) (libraryResponse, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			who, err := identify(r)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			out, err := fn(w, r, who)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			if out.body != nil {
				w.Header().Set("Content-Type", "application/json")
			}
			w.WriteHeader(out.status)
			if out.body != nil {
				_ = json.NewEncoder(w).Encode(out.body)
			}
		})
	}
	handle("POST /v1/uploads", func(w http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		var in app.UploadRequest
		if err := decodeLibrary(w, r, &in); err != nil {
			return libraryResponse{}, err
		}
		out, err := service.Upload(r.Context(), who, in)
		return libraryResponse{http.StatusCreated, out}, err
	})
	handle("POST /v1/documents", func(w http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		var in domain.ManualInput
		if err := decodeLibrary(w, r, &in); err != nil {
			return libraryResponse{}, err
		}
		out, created, err := service.Register(r.Context(), who, in, requestID(r.Context()))
		status := http.StatusOK
		if created {
			status = http.StatusCreated
		}
		return libraryResponse{status, out}, err
	})
	handle("GET /v1/documents", func(_ http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		query := r.URL.Query()
		filter := domain.ManualFilter{Limit: 50, Status: query.Get("status")}
		switch filter.Status {
		case "", "uploaded", "processing", "ready", "ready_with_gaps", "failed":
		default:
			return libraryResponse{}, domain.ErrBadRequest
		}
		if raw := query.Get("limit"); raw != "" {
			limit, err := strconv.Atoi(raw)
			if err != nil || limit < 1 || limit > 100 {
				return libraryResponse{}, domain.ErrBadRequest
			}
			filter.Limit = limit
		}
		if raw := query.Get("equipment_model_id"); raw != "" {
			id, err := domain.ParseEquipmentModelID(raw)
			if err != nil {
				return libraryResponse{}, err
			}
			filter.Model = id.String()
		}
		if raw := query.Get("cursor"); raw != "" {
			id, err := domain.ParseDocumentID(raw)
			if err != nil {
				return libraryResponse{}, err
			}
			filter.BeforeID = id.String()
		}
		out, err := service.Documents(r.Context(), who, filter)
		return libraryResponse{http.StatusOK, out}, err
	})
	handle("GET /v1/documents/{id}", func(_ http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		id, err := domain.ParseDocumentID(r.PathValue("id"))
		if err != nil {
			return libraryResponse{}, err
		}
		out, err := service.Document(r.Context(), who, id)
		return libraryResponse{http.StatusOK, out}, err
	})
	handle("PATCH /v1/documents/{id}", func(w http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		id, key, err := manualActionIDs(r)
		if err != nil {
			return libraryResponse{}, err
		}
		raw := r.Header.Get("If-Match")
		if len(raw) < 3 || raw[0] != '"' || raw[len(raw)-1] != '"' {
			return libraryResponse{}, domain.ErrBadRequest
		}
		version, err := strconv.Atoi(raw[1 : len(raw)-1])
		if err != nil || version < 1 {
			return libraryResponse{}, domain.ErrBadRequest
		}
		var in domain.ManualPatch
		if err := decodeLibrary(w, r, &in); err != nil {
			return libraryResponse{}, err
		}
		out, err := service.Patch(r.Context(), who, id, key, version, in)
		return libraryResponse{http.StatusOK, out}, err
	})
	handle("POST /v1/documents/{id}/retry", func(_ http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		id, key, err := manualActionIDs(r)
		if err != nil {
			return libraryResponse{}, err
		}
		out, err := service.Retry(r.Context(), who, id, key)
		return libraryResponse{http.StatusAccepted, out}, err
	})
	handle("DELETE /v1/documents/{id}", func(_ http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		id, err := domain.ParseDocumentID(r.PathValue("id"))
		if err != nil {
			return libraryResponse{}, err
		}
		return libraryResponse{status: http.StatusNoContent}, service.Delete(r.Context(), who, id, requestID(r.Context()))
	})
	handle("GET /v1/library/pages/{id}", func(_ http.ResponseWriter, r *http.Request, who auth.Principal) (libraryResponse, error) {
		id, err := domain.ParsePageID(r.PathValue("id"))
		if err != nil {
			return libraryResponse{}, err
		}
		out, err := service.Page(r.Context(), who, id)
		return libraryResponse{http.StatusOK, out}, err
	})
}

func manualActionIDs(r *http.Request) (domain.DocumentID, domain.IdempotencyKey, error) {
	id, err := domain.ParseDocumentID(r.PathValue("id"))
	if err != nil {
		return id, domain.IdempotencyKey{}, err
	}
	key, err := domain.ParseIdempotencyKey(r.Header.Get("Idempotency-Key"))
	return id, key, err
}

func decodeLibrary(w http.ResponseWriter, r *http.Request, out any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(out); err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			return err
		}
		return domain.ErrBadRequest
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return domain.ErrBadRequest
	}
	return nil
}
