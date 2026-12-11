package observe

import (
	"io"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStorageReadingIsExported(t *testing.T) {
	StorageReading(91.5, 90*time.Minute)
	out := httptest.NewRecorder()
	Handler().ServeHTTP(out, httptest.NewRequest("GET", "/metrics", nil))
	body, _ := io.ReadAll(out.Body)
	for _, want := range []string{"ductdelta_storage_used_percent 91.5", "ductdelta_storage_observation_age_seconds 5400"} {
		if !strings.Contains(string(body), want) {
			t.Errorf("metrics missing %q", want)
		}
	}
}
