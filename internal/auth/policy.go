package auth

import "github.com/nyashahama/ductdelta-app/internal/domain"

// Role describes a user's permissions within their tenant.
type Role string

const (
	Tech  Role = "tech"
	Lead  Role = "lead"
	Admin Role = "admin"
)

func (r Role) Valid() bool {
	return r == Tech || r == Lead || r == Admin
}

// Action names the policy rows defined in the security design.
type Action string

const (
	UseOwnJobs               Action = "use_own_jobs"
	ManageOwnJobAndDevices   Action = "manage_own_job_and_devices"
	ViewAssets               Action = "view_assets"
	RecordFieldAssets        Action = "record_field_assets"
	ViewTenantJobs           Action = "view_tenant_jobs"
	SearchLibrary            Action = "search_library"
	ManageSitesAndModels     Action = "manage_sites_and_models"
	ManageDocuments          Action = "manage_documents"
	EditOwnFix               Action = "edit_own_fix"
	ReviewFixesAndReopenJobs Action = "review_fixes_and_reopen_jobs"
	ManageUsers              Action = "manage_users"
	ManageTenantData         Action = "manage_tenant_data"
)

type permission struct {
	minimum Role
	own     bool
}

var policy = map[Action]permission{
	UseOwnJobs:               {minimum: Tech, own: true},
	ManageOwnJobAndDevices:   {minimum: Tech, own: true},
	ViewAssets:               {minimum: Tech},
	RecordFieldAssets:        {minimum: Tech},
	ViewTenantJobs:           {minimum: Lead},
	SearchLibrary:            {minimum: Tech},
	ManageSitesAndModels:     {minimum: Lead},
	ManageDocuments:          {minimum: Lead},
	EditOwnFix:               {minimum: Tech, own: true},
	ReviewFixesAndReopenJobs: {minimum: Lead},
	ManageUsers:              {minimum: Admin},
	ManageTenantData:         {minimum: Admin},
}

// Principal is the authenticated session, including the live role.
type Principal struct {
	SessionID domain.AuthSessionID
	UserID    domain.UserID
	TenantID  domain.TenantID
	Role      Role
	Kind      SessionKind
}

// Resource specifies the authorization boundary of a record or collection.
type Resource struct {
	TenantID domain.TenantID
	OwnerID  domain.UserID
}

func Require(user Principal, action Action, resource Resource) error {
	if user.UserID.IsZero() || user.TenantID.IsZero() {
		return domain.ErrUnauthenticated
	}
	if !allowed(user.Role, action, user.UserID == resource.OwnerID, user.TenantID == resource.TenantID) {
		return domain.ErrForbidden
	}
	return nil
}

func allowed(role Role, action Action, owns, sameTenant bool) bool {
	p, exists := policy[action]
	if !exists || !sameTenant || (p.own && !owns) || !role.Valid() {
		return false
	}
	return p.minimum == Tech || role == p.minimum || role == Admin
}

// SessionKind separates mobile bearer tokens from browser cookie sessions.
type SessionKind string

const (
	Bearer SessionKind = "bearer"
	Cookie SessionKind = "cookie"
)
