package web

import (
	"bytes"
	"io"
	"net/http"
	"os"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
)

func csvHeaders(w http.ResponseWriter, name string, size int64) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=\""+name+".csv\"")
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}

func (h tenantDataHTTP) importTemplate(w http.ResponseWriter, r *http.Request, _ auth.Principal) error {
	var file bytes.Buffer
	kind := r.PathValue("kind")
	if err := app.ImportTemplate(kind, &file); err != nil {
		return err
	}
	csvHeaders(w, kind, int64(file.Len()))
	_, _ = file.WriteTo(w)
	return nil
}

func (h tenantDataHTTP) workOrders(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	// Complete the bounded report before sending headers. A failed query or
	// invalid date range must never look like a successful partial download.
	file, err := os.CreateTemp("", "ductdelta-work-orders-*.csv")
	if err != nil {
		return err
	}
	defer func() {
		_ = file.Close()
		_ = os.Remove(file.Name())
	}()
	q := r.URL.Query()
	if err := h.service.WriteWorkOrders(r.Context(), p, file, q.Get("from"), q.Get("through"), requestID(r.Context())); err != nil {
		return err
	}
	size, err := file.Seek(0, io.SeekCurrent)
	if err != nil {
		return err
	}
	csvHeaders(w, "work-orders", size)
	_, _ = io.Copy(w, io.NewSectionReader(file, 0, size))
	return nil
}
