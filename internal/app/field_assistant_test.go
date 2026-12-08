package app

import (
	"math"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestCleanNameplateRequiresTechnicianConfirmation(t *testing.T) {
	trane, poorlyRead, serial := " Trane ", "maybe YSC", "S100"
	input := domain.NameplateFields{
		Manufacturer: domain.NameplateField{Value: &trane, Confidence: .96},
		Model:        domain.NameplateField{Value: &poorlyRead, Confidence: .55},
		Serial:       domain.NameplateField{Value: &serial, Confidence: math.NaN()},
	}
	got, confirm := cleanNameplate(input)
	if !confirm || got.Model.Value != nil || got.Serial.Value != nil || got.Manufacturer.Value == nil || *got.Manufacturer.Value != "Trane" {
		t.Fatalf("cleaned nameplate = %+v, confirmation %t", got, confirm)
	}
}
