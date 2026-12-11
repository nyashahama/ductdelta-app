// Package loadseed builds isolated, synthetic datasets for the load harness.
package loadseed

import (
	"fmt"
	"math"
	"math/rand/v2"
)

type Profile struct {
	Tenants, SmallDocuments, LargeDocuments, PagesPerDoc, CodesPerDoc int
	UsersPerTenant, JobsPerTenant, WatchersPerTenant                  int
}

func ProfileFor(name string) (Profile, error) {
	switch name {
	case "smoke":
		return Profile{Tenants: 4, SmallDocuments: 2, LargeDocuments: 8, PagesPerDoc: 20, CodesPerDoc: 4, UsersPerTenant: 6, JobsPerTenant: 10, WatchersPerTenant: 3}, nil
	case "full", "concurrency":
		pages := 300
		if name == "concurrency" {
			pages = 20
		}
		return Profile{Tenants: 50, SmallDocuments: 20, LargeDocuments: 80, PagesPerDoc: pages, CodesPerDoc: 10, UsersPerTenant: 40, JobsPerTenant: 200, WatchersPerTenant: 6}, nil
	default:
		return Profile{}, fmt.Errorf("unknown load fixture profile %q", name)
	}
}
func (p Profile) Documents(tenant int) int {
	if tenant < p.Tenants/2 {
		return p.SmallDocuments
	}
	return p.LargeDocuments
}

var Topics = []string{"contactor voltage", "refrigerant pressure", "evaporator airflow", "condenser fan", "ignition flame", "compressor current", "capacitor testing", "defrost controller"}

func Vector(topic int, seed uint64) []float32 {
	r := rand.New(rand.NewPCG(seed+1, uint64(topic)+23)) // #nosec G404 G115 -- Deterministic synthetic fixture data and bounded topic index.
	const dimensions = 1024
	out := make([]float32, dimensions)
	var squared float64
	for i := range out {
		x := (r.Float32() - 0.5) * 0.1
		if i%len(Topics) == topic {
			x += 0.35
		}
		out[i] = x
		squared += float64(x * x)
	}
	norm := float32(math.Sqrt(squared))
	for i := range out {
		out[i] /= norm
	}
	return out
}
