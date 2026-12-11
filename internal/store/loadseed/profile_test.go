package loadseed

import (
	"math"
	"slices"
	"testing"
)

func TestDesignPointSeedCardinality(t *testing.T) {
	for _, tc := range []struct {
		name  string
		pages int
	}{{"full", 750000}, {"concurrency", 50000}} {
		t.Run(tc.name, func(t *testing.T) {
			checkDesignCardinality(t, tc.name, tc.pages)
		})
	}
}

func checkDesignCardinality(t *testing.T, name string, wantPages int) {
	t.Helper()
	p, err := ProfileFor(name)
	if err != nil {
		t.Fatal(err)
	}
	var pages, users, codes, jobs, docs int
	var smallest, largest = 1 << 30, 0
	for i := range p.Tenants {
		documents := p.Documents(i)
		docs += documents
		pages += documents * p.PagesPerDoc
		codes += documents * p.CodesPerDoc
		users += p.UsersPerTenant
		jobs += p.JobsPerTenant
		smallest = min(smallest, documents)
		largest = max(largest, documents)
	}
	if p.Tenants != 50 || docs != 2500 || pages != wantPages || p.Tenants*p.WatchersPerTenant != 300 || users != 2000 || codes != 25000 || jobs != 10000 || largest <= smallest {
		t.Fatalf("tenants=%d docs=%d pages=%d users=%d codes=%d jobs=%d min/max=%d/%d", p.Tenants, docs, pages, users, codes, jobs, smallest, largest)
	}
}

func TestVectorFixtureIsUnitLengthAndHasUniqueNoise(t *testing.T) {
	a, b, c := Vector(1, 55), Vector(1, 56), Vector(2, 55)
	if len(a) != 1024 || !slices.Equal(a, Vector(1, 55)) || slices.Equal(a, b) {
		t.Fatal("vectors are not stable unique 1024D fixtures")
	}
	var norm float64
	var within, across float64
	for i, v := range a {
		norm += float64(v * v)
		within += float64(v * b[i])
		across += float64(v * c[i])
	}
	if math.Abs(norm-1) > 1e-6 || within <= across {
		t.Fatalf("norm %.8f; within %.4f across %.4f", norm, within, across)
	}
}

func TestLoadDSNChecksSocketBeforeConnecting(t *testing.T) {
	root := "/tmp/ductdelta-load-test"
	socket := "dbname=ductdelta_load host=" + root + "/socket sslmode=disable user="
	if err := CheckDSN(socket+"ductdelta_owner", root, "ductdelta_owner"); err != nil {
		t.Fatal(err)
	}
	for _, dsn := range []string{
		"dbname=ductdelta_load host=127.0.0.1 user=ductdelta_owner sslmode=disable",
		socket + "ductdelta_app",
		"dbname=another host=" + root + "/socket user=ductdelta_owner sslmode=disable",
	} {
		if err := CheckDSN(dsn, root, "ductdelta_owner"); err == nil {
			t.Error("accepted unrelated database")
		}
	}
}
