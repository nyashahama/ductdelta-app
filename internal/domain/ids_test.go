package domain

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestIDs(t *testing.T) {
	const valid = "018e8a4b-c6d2-767a-8e7f-9a2e84c70f13"
	type idValue interface {
		String() string
		IsZero() bool
		MarshalText() ([]byte, error)
		UnmarshalText([]byte) error
	}
	tests := []idValue{
		new(TenantID), new(UserID), new(AuthSessionID), new(ManufacturerID),
		new(EquipmentModelID), new(SiteID), new(AssetID), new(DocumentID), new(PageID),
		new(FaultCodeID), new(PartID), new(JobID), new(SessionID), new(EventID),
		new(FixRecordID), new(ImportID), new(ExportID), new(AttemptID), new(IdempotencyKey),
	}
	for _, id := range tests {
		if !id.IsZero() {
			t.Errorf("zero %T returns false for IsZero", id)
		}
		if err := json.Unmarshal([]byte("\""+valid+"\""), id); err != nil {
			t.Fatalf("unmarshal %T: %v", id, err)
		}
		if id.IsZero() || id.String() != valid {
			t.Errorf("%T parsed to %v", id, id)
		}
		wire, err := json.Marshal(id)
		if err != nil || string(wire) != "\""+valid+"\"" {
			t.Errorf("marshal %T: %s, %v", id, wire, err)
		}
		for _, invalid := range []string{"", "00000000-0000-0000-0000-000000000000", "garbage", valid + "0"} {
			if err := id.UnmarshalText([]byte(invalid)); !errors.Is(err, ErrBadRequest) || id.String() != valid {
				t.Errorf("unmarshal invalid %q into %T: got %v, now %v", invalid, id, err, id)
			}
		}
	}
	tenant, err := ParseTenantID(valid)
	if err != nil || tenant.String() != valid {
		t.Errorf("ParseTenantID(%q) = %v, %v", valid, tenant, err)
	}
}
