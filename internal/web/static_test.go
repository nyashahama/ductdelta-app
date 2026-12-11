package web

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStaticHTMXAssetsServedUnderCSP(t *testing.T) {
	mux := NewMux(nil)
	for _, name := range []string{"htmx.min.js", "htmx-ext-sse.js"} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/static/"+name, nil))
		if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Type"), "javascript") || w.Body.Len() < 1000 {
			t.Fatalf("%s HTTP %d", name, w.Code)
		}
	}
}
