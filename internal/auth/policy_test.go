package auth

import "testing"

func TestRolePolicy(t *testing.T) {
	tests := []struct {
		action Action
		want   [3]bool
	}{
		{UseOwnJobs, [3]bool{true, true, true}},
		{ManageOwnJobAndDevices, [3]bool{true, true, true}},
		{ViewAssets, [3]bool{true, true, true}},
		{RecordFieldAssets, [3]bool{true, true, true}},
		{ViewTenantJobs, [3]bool{false, true, true}},
		{SearchLibrary, [3]bool{true, true, true}},
		{ManageSitesAndModels, [3]bool{false, true, true}},
		{ManageDocuments, [3]bool{false, true, true}},
		{EditOwnFix, [3]bool{true, true, true}},
		{ReviewFixesAndReopenJobs, [3]bool{false, true, true}},
		{ManageUsers, [3]bool{false, false, true}},
		{ManageTenantData, [3]bool{false, false, true}},
	}
	for _, test := range tests {
		for i, role := range []Role{Tech, Lead, Admin} {
			if got := allowed(role, test.action, true, true); got != test.want[i] {
				t.Errorf("%s %s: got %t, want %t", role, test.action, got, test.want[i])
			}
			if allowed(role, test.action, true, false) {
				t.Errorf("%s %s allowed across tenants", role, test.action)
			}
		}
	}
	if allowed(Admin, ManageOwnJobAndDevices, false, true) {
		t.Fatal("admin can use own-device permission against another user's device")
	}
	if allowed(Role("unknown"), SearchLibrary, true, true) || allowed(Admin, Action("unknown"), true, true) {
		t.Fatal("policy did not fail closed")
	}
}
