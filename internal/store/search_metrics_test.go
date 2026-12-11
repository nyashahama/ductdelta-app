package store_test

import (
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/observe"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestLibrarySearchMetricsCountCompletedRankingModes(t *testing.T) {
	_, tenant, model, pg := searchFixture(t, 3)
	pool, err := store.OpenPool(t.Context(), pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	read := func(mode string) int {
		w := httptest.NewRecorder()
		observe.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
		prefix := `ductdelta_library_searches_total{mode="` + mode + `"} `
		for line := range strings.SplitSeq(w.Body.String(), "\n") {
			if value, ok := strings.CutPrefix(line, prefix); ok {
				n, err := strconv.Atoi(value)
				if err != nil {
					t.Fatal(err)
				}
				return n
			}
		}
		return 0
	}
	ranking := store.NewSearchStore(pool)
	req := domain.SearchRequest{Query: "fan", EquipmentModelID: &model, Limit: 5}
	vector := make([]float32, 1024)
	vector[0] = 1
	for _, tc := range []struct {
		mode  string
		input []float32
	}{{"hybrid", vector}, {"text", nil}} {
		before := read(tc.mode)
		if _, err := ranking.RankPages(t.Context(), tenant, req, nil, nil, tc.input); err != nil {
			t.Fatal(err)
		}
		if got := read(tc.mode); got != before+1 {
			t.Fatalf("%s ranked searches: got %d, want %d", tc.mode, got, before+1)
		}
	}
}
