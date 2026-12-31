package domain

import (
	"errors"
	"math"
	"testing"
)

func TestReadingBounds(t *testing.T) {
	tests := []struct {
		unit                                   Unit
		normalMin, normalMax, hardMin, hardMax float64
	}{
		{VAC, 0, 660, 0, 15000}, {VDC, -120, 120, -1500, 1500},
		{A, 0, 400, 0, 5000}, {Ohm, 0, 1e7, 0, 1e12}, {UF, 0, 1500, 0, 100000},
		{PSIG, -14.7, 650, -14.7, 3000}, {KPa, -101.3, 4500, -101.3, 20700},
		{InWC, -20, 60, -400, 1000}, {Pa, -5000, 15000, -100000, 250000},
		{DegF, -60, 400, -459.67, 2500}, {DegC, -51, 205, -273.15, 1370},
		{RPM, 0, 6000, 0, 50000}, {Percent, 0, 100, -10, 150}, {Hz, 0, 400, 0, 10000},
	}
	for _, tt := range tests {
		t.Run(string(tt.unit), func(t *testing.T) {
			for _, tc := range []struct {
				value            float64
				confirm, allowed bool
			}{
				{tt.normalMin, false, true}, {tt.normalMax, false, true},
				{tt.hardMin, true, true}, {tt.hardMax, true, true}, {tt.hardMax, false, false},
				{math.Nextafter(tt.hardMin, math.Inf(-1)), true, false},
				{math.Nextafter(tt.hardMax, math.Inf(1)), true, false},
				{math.NaN(), true, false}, {math.Inf(1), true, false}, {math.Inf(-1), true, false},
			} {
				err := ValidateReading(Quantity{Value: tc.value, Unit: tt.unit}, tc.confirm)
				if tc.allowed && err != nil || !tc.allowed && !errors.Is(err, ErrValidation) {
					t.Errorf("ValidateReading(value=%v, confirm=%t) = %v", tc.value, tc.confirm, err)
				}
			}
		})
	}
	var fields *ValidationError
	err := ValidateReading(Quantity{Value: 700, Unit: VAC}, false)
	if !errors.As(err, &fields) || fields.Fields[0] != (FieldError{
		Field:   "payload.quantity.value",
		Message: "Value is outside normal HVAC/R range; confirm the reading to continue",
	}) {
		t.Fatalf("out of range error = %v", err)
	}
}

func TestConvertReading(t *testing.T) {
	for _, tc := range []struct {
		from, to    Unit
		value, want float64
	}{
		{KPa, PSIG, 6.894757293168, 1}, {PSIG, KPa, 1, 6.894757293168},
		{Pa, InWC, 249.08891, 1}, {InWC, Pa, 1, 249.08891},
		{DegC, DegF, 100, 212}, {DegF, DegC, 212, 100}, {A, A, 5, 5},
	} {
		got, err := (Quantity{Value: tc.value, Unit: tc.from}).Convert(tc.to)
		if err != nil || got.Unit != tc.to || math.Abs(got.Value-tc.want) > 1e-12 {
			t.Errorf("Convert(%v %s to %s) = %+v, %v", tc.value, tc.from, tc.to, got, err)
		}
	}
	for _, tc := range []struct{ from, to Unit }{{VAC, VDC}, {Pa, KPa}, {"bad", "bad"}} {
		_, err := (Quantity{Value: 1, Unit: tc.from}).Convert(tc.to)
		if !errors.Is(err, ErrValidation) {
			t.Errorf("Convert from %s to %s = %v", tc.from, tc.to, err)
		}
	}
}

func TestReadingWithinExpected(t *testing.T) {
	tolerance := 1.8
	expected := Expected{Value: 32, Unit: DegF, Tolerance: &tolerance}
	for _, tc := range []struct {
		value float64
		want  bool
	}{{1, true}, {-1, true}, {1.01, false}} {
		got, err := WithinExpected(Quantity{Value: tc.value, Unit: DegC}, expected)
		if err != nil || got == nil || *got != tc.want {
			t.Errorf("WithinExpected(%v degC, %+v) = %v, %v, want %t", tc.value, expected, got, err, tc.want)
		}
	}
	expected.Tolerance = nil
	got, err := WithinExpected(Quantity{Value: 0, Unit: DegC}, expected)
	if got != nil || err != nil {
		t.Errorf("WithinExpected without tolerance = %v, %v", got, err)
	}
}

func TestResistanceToleranceEndpoints(t *testing.T) {
	for _, tc := range []struct {
		target, tolerance, reading float64
		within                     bool
	}{
		{9_000_000.01, 0.12, 9_000_000.13, true},
		{9_000_000.01, 0.12, 9_000_000.13000001, false},
		{9_000_000.05, 0.01, 9_000_000.04, true},
		{1e12, 0.01, 999_999_999_999.99, true},
		{1e12, 0.119999, 999_999_999_999.88, false},
		{0.1, 0.000999999, 0.101, true},
		{0.1, 0.000999998, 0.101, false},
	} {
		expected := Expected{Value: tc.target, Unit: Ohm, Tolerance: &tc.tolerance}
		got, err := WithinExpected(Quantity{Value: tc.reading, Unit: Ohm}, expected)
		if err != nil || got == nil || *got != tc.within {
			t.Errorf("%g Ω against %g ± %g Ω, want within=%t, err=%v",
				tc.reading, tc.target, tc.tolerance, tc.within, err)
		}
	}
}

func TestSignedDecimalTolerance(t *testing.T) {
	tolerance := 0.000999999
	expected := Expected{Value: -0.1, Unit: VDC, Tolerance: &tolerance}
	for _, tc := range []struct {
		value  float64
		within bool
	}{
		{-0.101, true},
		{-0.1010000001, false},
		{-0.099, true},
		{-0.0989999999, false},
	} {
		got, err := WithinExpected(Quantity{Value: tc.value, Unit: VDC}, expected)
		if err != nil || got == nil || *got != tc.within {
			t.Errorf("%g VDC against -0.1 ± %g VDC, want within=%t, err=%v", tc.value, tolerance, tc.within, err)
		}
	}
}

func TestDisplayReading(t *testing.T) {
	for _, tc := range []struct {
		input  Quantity
		system UnitSystem
		want   Quantity
	}{
		{Quantity{1, PSIG}, Metric, Quantity{6.9, KPa}},
		{Quantity{300, Pa}, Imperial, Quantity{1.2, InWC}},
		{Quantity{1.2345, InWC}, Imperial, Quantity{1.23, InWC}},
		{Quantity{1, DegF}, Metric, Quantity{-17.2, DegC}},
		{Quantity{1.2345, A}, Imperial, Quantity{1.2345, A}},
	} {
		got, err := tc.input.Display(tc.system)
		if err != nil || got != tc.want {
			t.Errorf("Display(%+v, %s) = %+v, %v, want %+v", tc.input, tc.system, got, err, tc.want)
		}
	}
}
