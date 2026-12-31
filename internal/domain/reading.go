package domain

import (
	"math"
	"math/big"
	"strconv"
	"strings"
)

// Unit is the unit in which a quantity was measured.
type Unit string

const (
	VAC     Unit = "VAC"
	VDC     Unit = "VDC"
	A       Unit = "A"
	Ohm     Unit = "ohm"
	UF      Unit = "uF"
	PSIG    Unit = "psig"
	KPa     Unit = "kPa"
	InWC    Unit = "inWC"
	Pa      Unit = "Pa"
	DegF    Unit = "degF"
	DegC    Unit = "degC"
	RPM     Unit = "RPM"
	Percent Unit = "percent"
	Hz      Unit = "Hz"
)

// Dimension identifies units that can be converted into one another.
type Dimension string

const (
	VoltageAC     Dimension = "voltage_ac"
	VoltageDC     Dimension = "voltage_dc"
	Current       Dimension = "current"
	Resistance    Dimension = "resistance"
	Capacitance   Dimension = "capacitance"
	PressureGauge Dimension = "pressure_gauge"
	PressureDiff  Dimension = "pressure_diff"
	Temperature   Dimension = "temperature"
	Speed         Dimension = "speed"
	Ratio         Dimension = "ratio"
	Frequency     Dimension = "frequency"
)

type unitSpec struct {
	dimension            Dimension
	normalMin, normalMax float64
	hardMin, hardMax     float64
}

var units = map[Unit]unitSpec{
	VAC:     {VoltageAC, 0, 660, 0, 15000},
	VDC:     {VoltageDC, -120, 120, -1500, 1500},
	A:       {Current, 0, 400, 0, 5000},
	Ohm:     {Resistance, 0, 1e7, 0, 1e12},
	UF:      {Capacitance, 0, 1500, 0, 100000},
	PSIG:    {PressureGauge, -14.7, 650, -14.7, 3000},
	KPa:     {PressureGauge, -101.3, 4500, -101.3, 20700},
	InWC:    {PressureDiff, -20, 60, -400, 1000},
	Pa:      {PressureDiff, -5000, 15000, -100000, 250000},
	DegF:    {Temperature, -60, 400, -459.67, 2500},
	DegC:    {Temperature, -51, 205, -273.15, 1370},
	RPM:     {Speed, 0, 6000, 0, 50000},
	Percent: {Ratio, 0, 100, -10, 150},
	Hz:      {Frequency, 0, 400, 0, 10000},
}

// Dimension returns the unit's compatibility class, or the empty value if unknown.
func (u Unit) Dimension() Dimension { return units[u].dimension }

// UnitSystem chooses the display units used for pressure and temperature.
type UnitSystem string

const (
	Imperial UnitSystem = "imperial"
	Metric   UnitSystem = "metric"
)

// Quantity preserves the numeric value and unit supplied by the technician.
type Quantity struct {
	Value float64 `json:"value"`
	Unit  Unit    `json:"unit"`
}

// Expected describes the target reading and optional tolerance in the same unit.
type Expected struct {
	Value     float64  `json:"value"`
	Unit      Unit     `json:"unit"`
	Tolerance *float64 `json:"tolerance,omitempty"`
}

func finite(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}

// ValidateReading checks physical bounds and requires confirmation outside the normal range.
func ValidateReading(reading Quantity, confirmedOutOfRange bool) error {
	spec, ok := units[reading.Unit]
	if !ok {
		return invalidField("payload.quantity.unit", "Unknown unit")
	}
	value := reading.Value
	if !finite(value) || value < spec.hardMin || value > spec.hardMax {
		return invalidField("payload.quantity.value", "Value is outside physical limits")
	}
	if !confirmedOutOfRange && (value < spec.normalMin || value > spec.normalMax) {
		return invalidField("payload.quantity.value", "Value is outside normal HVAC/R range; confirm the reading to continue")
	}
	return nil
}

// Convert changes between compatible units without display rounding.
func (q Quantity) Convert(to Unit) (Quantity, error) {
	if q.Unit.Dimension() == "" || q.Unit.Dimension() != to.Dimension() {
		return Quantity{}, invalidField("payload.quantity.unit", "Unit is incompatible")
	}
	value := q.Value
	if q.Unit != to {
		const kPaPerPSIG = 6.894757293168
		const paPerInWC = 249.08891
		switch to {
		case PSIG:
			value /= kPaPerPSIG
		case KPa:
			value *= kPaPerPSIG
		case InWC:
			value /= paPerInWC
		case Pa:
			value *= paPerInWC
		case DegF:
			value = value*9/5 + 32
		case DegC:
			value = (value - 32) * 5 / 9
		}
	}
	if !finite(value) {
		return Quantity{}, invalidField("payload.quantity.value", "Value must be finite")
	}
	return Quantity{Value: value, Unit: to}, nil
}

// Display converts and rounds pressure and temperature without changing the stored reading.
func (q Quantity) Display(system UnitSystem) (Quantity, error) {
	to := q.Unit
	switch q.Unit.Dimension() {
	case PressureGauge:
		to = PSIG
		if system == Metric {
			to = KPa
		}
	case PressureDiff:
		to = InWC
		if system == Metric {
			to = Pa
		}
	case Temperature:
		to = DegF
		if system == Metric {
			to = DegC
		}
	default:
		return q.Convert(to)
	}
	converted, err := q.Convert(to)
	if err != nil {
		return Quantity{}, err
	}
	factor := 10.0
	if to == InWC {
		factor = 100
	}
	if math.Abs(converted.Value) <= math.MaxFloat64/factor {
		converted.Value = math.Round(converted.Value*factor) / factor
	}
	return converted, nil
}

// WithinExpected compares a reading to the expected value after conversion.
// A nil result means the card supplies no tolerance.
func WithinExpected(reading Quantity, expected Expected) (*bool, error) {
	converted, err := reading.Convert(expected.Unit)
	if err != nil {
		return nil, err
	}
	if !finite(expected.Value) {
		return nil, invalidField("expected.value", "Value must be finite")
	}
	if expected.Tolerance == nil {
		return nil, nil
	}
	tolerance := *expected.Tolerance
	if !finite(tolerance) || tolerance < 0 {
		return nil, invalidField("expected.tolerance", "Tolerance must be finite and non-negative")
	}
	// Compare the decimals carried by the JSON numbers. Binary subtraction
	// can put a reading exactly on the limit outside the band, or vice versa.
	gap := new(big.Rat).Sub(readingDecimal(converted.Value), readingDecimal(expected.Value))
	limit := new(big.Rat).Add(readingDecimal(tolerance), big.NewRat(1, 1_000_000_000))
	within := gap.Abs(gap).Cmp(limit) <= 0
	return &within, nil
}

// The caller only passes finite numbers. Fixed notation bounds the fraction
// to 324 places even for the smallest nonzero float64.
func readingDecimal(value float64) *big.Rat {
	whole, fraction, _ := strings.Cut(strconv.FormatFloat(value, 'f', -1, 64), ".")
	digits, _ := new(big.Int).SetString(whole+fraction, 10)
	scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(len(fraction))), nil)
	return new(big.Rat).SetFrac(digits, scale)
}
