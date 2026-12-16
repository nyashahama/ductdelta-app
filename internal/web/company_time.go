package web

import (
	"context"
	"time"
)

type companyZoneKey struct{}

// Resolve once per page. Go treats "Local" as the server's own zone.
func withCompanyZone(ctx context.Context) context.Context {
	session, ok := AuthenticatedSession(ctx)
	if !ok || session.Tenant.TimeZone == "Local" {
		return ctx
	}
	zone, err := time.LoadLocation(session.Tenant.TimeZone)
	if err != nil {
		return ctx
	}
	return context.WithValue(ctx, companyZoneKey{}, zone)
}

func companyTime(ctx context.Context, instant time.Time) time.Time {
	if zone, ok := ctx.Value(companyZoneKey{}).(*time.Location); ok {
		return instant.In(zone)
	}
	return instant.UTC()
}

func companyStamp(ctx context.Context, instant time.Time) string {
	local := companyTime(ctx, instant)
	label := local.Format("2 Jan 2006, 15:04 UTC")
	// Keep the two occurrences of a repeated autumn hour distinct.
	if _, offset := local.Zone(); offset != 0 {
		label += local.Format("-07:00")
	}
	return label
}
