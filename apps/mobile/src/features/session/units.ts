import type { Quantity, StoredStepCard, Tenant, Unit } from '@/api/schemas';
import { readingText } from '@/messages';

type UnitSpec = {
  dimension: string;
  label: string;
  normal: [number, number];
  hard: [number, number];
};

/** Mirrors internal/domain/reading.go so the app can warn before the server refuses. */
export const unitSpecs: Record<Unit, UnitSpec> = {
  VAC: { dimension: 'voltage_ac', label: 'V AC', normal: [0, 660], hard: [0, 15000] },
  VDC: { dimension: 'voltage_dc', label: 'V DC', normal: [-120, 120], hard: [-1500, 1500] },
  A: { dimension: 'current', label: 'A', normal: [0, 400], hard: [0, 5000] },
  ohm: { dimension: 'resistance', label: 'Ω', normal: [0, 1e7], hard: [0, 1e12] },
  uF: { dimension: 'capacitance', label: 'µF', normal: [0, 1500], hard: [0, 100000] },
  psig: { dimension: 'pressure_gauge', label: 'psig', normal: [-14.7, 650], hard: [-14.7, 3000] },
  kPa: { dimension: 'pressure_gauge', label: 'kPa', normal: [-101.3, 4500], hard: [-101.3, 20700] },
  inWC: { dimension: 'pressure_diff', label: 'in. WC', normal: [-20, 60], hard: [-400, 1000] },
  Pa: { dimension: 'pressure_diff', label: 'Pa', normal: [-5000, 15000], hard: [-100000, 250000] },
  degF: { dimension: 'temperature', label: '°F', normal: [-60, 400], hard: [-459.67, 2500] },
  degC: { dimension: 'temperature', label: '°C', normal: [-51, 205], hard: [-273.15, 1370] },
  RPM: { dimension: 'speed', label: 'RPM', normal: [0, 6000], hard: [0, 50000] },
  percent: { dimension: 'ratio', label: '%', normal: [0, 100], hard: [-10, 150] },
  Hz: { dimension: 'frequency', label: 'Hz', normal: [0, 400], hard: [0, 10000] },
};

export const allUnits = Object.keys(unitSpecs) as Unit[];

export function unitLabel(unit: Unit): string {
  return unitSpecs[unit].label;
}

/** Units the server accepts for a card that expects `unit`. */
export function compatibleUnits(unit: Unit): Unit[] {
  const dimension = unitSpecs[unit].dimension;
  return allUnits.filter((u) => unitSpecs[u].dimension === dimension);
}

// Allow the server's full 13-digit resistance limit. Leave two more
// decimal digits within the range that round-trips through a JSON number.
export const maxReadingDigits = 15;

function tooManyDigits(text: string) {
  return text.replace(/[-.]/g, '').length > maxReadingDigits;
}

export type ReadingCheck =
  | { kind: 'incompatible' }
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'impossible'; range: [number, number] }
  | { kind: 'unusual'; range: [number, number] }
  | { kind: 'ok' };

/** Parses what the technician typed on the reading pad. */
export function parseReading(text: string): number | null {
  if (tooManyDigits(text) || !/^-?(\d+\.?\d*|\.\d+)$/.test(text)) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function checkReading(text: string, unit: Unit, expected?: Unit): ReadingCheck {
  if (expected && unitSpecs[unit].dimension !== unitSpecs[expected].dimension) {
    return { kind: 'incompatible' };
  }
  if (text === '' || text === '-') {
    return { kind: 'empty' };
  }
  const value = parseReading(text);
  if (value === null) {
    return { kind: 'invalid' };
  }
  const spec = unitSpecs[unit];
  if (value < spec.hard[0] || value > spec.hard[1]) {
    return { kind: 'impossible', range: spec.hard };
  }
  if (value < spec.normal[0] || value > spec.normal[1]) {
    return { kind: 'unusual', range: spec.normal };
  }
  return { kind: 'ok' };
}

/** Mirrors domain.Quantity.Display. A meter can still use either compatible unit. */
export function preferredUnit(unit: Unit, system: Tenant['unit_system']): Unit {
  switch (unitSpecs[unit].dimension) {
    case 'pressure_gauge': return system === 'metric' ? 'kPa' : 'psig';
    case 'pressure_diff': return system === 'metric' ? 'Pa' : 'inWC';
    case 'temperature': return system === 'metric' ? 'degC' : 'degF';
    default: return unit;
  }
}

/** A rounded equivalent for display alongside the original, never for validation or storage. */
export function companyEquivalent(q: Quantity, system: Tenant['unit_system']): Quantity | null {
  const unit = preferredUnit(q.unit, system);
  if (q.unit === unit) return null;
  const value = readingIn(q, unit);
  if (value === null) return null;
  const factor = unit === 'inWC' ? 100 : 10;
  return { unit, value: Math.sign(value) * Math.round(Math.abs(value) * factor) / factor };
}

function decimal(value: number) {
  const [mantissa = '', power] = value.toExponential().split('e');
  const [whole = '', fraction = ''] = mantissa.split('.');
  return { digits: whole + fraction, places: fraction.length - Number(power) };
}

// Subtracting large, close binary numbers can flip the verdict at either end.
// Align the shortest decimal representations, including the server's allowance.
function withinTolerance(reading: number, target: number, tolerance: number): boolean {
  const measured = decimal(reading);
  const expected = decimal(target);
  const limit = decimal(tolerance);
  const allowance = decimal(1e-9);
  const places = Math.max(measured.places, expected.places, limit.places, allowance.places);
  const scaled = (v: ReturnType<typeof decimal>) => BigInt(v.digits + '0'.repeat(places - v.places));
  const gap = scaled(measured) - scaled(expected);
  return (gap < 0n ? -gap : gap) <= scaled(limit) + scaled(allowance);
}

/** Where a reading sits against the card's expected value, for display only. */
export function compareToExpected(
  value: number,
  unit: Unit,
  expected: { value: number; unit: Unit; tolerance?: number } | null | undefined,
): 'below' | 'within' | 'above' | null {
  if (!expected || expected.tolerance === undefined) return null;
  const converted = readingIn({ value, unit }, expected.unit);
  if (converted === null || !Number.isFinite(converted) || !Number.isFinite(expected.value)
    || !Number.isFinite(expected.tolerance) || expected.tolerance < 0) return null;
  if (withinTolerance(converted, expected.value, expected.tolerance)) return 'within';
  return converted < expected.value ? 'below' : 'above';
}

/** Applies one reading-pad key press to the typed text. */
export function pressKey(text: string, key: string): string {
  switch (key) {
    case 'back':
      return text.slice(0, -1);
    case 'sign':
      return text.startsWith('-') ? text.slice(1) : `-${text}`;
    case '.':
      if (text.includes('.')) {
        return text;
      }
      return text === '' || text === '-' ? `${text}0.` : `${text}.`;
    default: {
      if (!/^\d$/.test(key)) {
        return text;
      }
      // Keep the first excess digit in the draft so no shortened value
      // can be submitted, including after the keypad is reopened.
      if (tooManyDigits(text)) {
        return text;
      }
      if (text === '0') {
        return key;
      }
      if (text === '-0') {
        return `-${key}`;
      }
      return text + key;
    }
  }
}

const halfDisplayIncrement = 0.0005;

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Number.isInteger(value)) return String(value);
  if (Math.abs(value) < halfDisplayIncrement) return readingInputText(value);
  // Use decimal digits for ties. Multiplying 0.5005 by 1000 first loses the tie,
  // and Math.round would round a negative tie towards zero.
  const { digits, places } = decimal(Math.abs(value));
  if (places <= 3) return String(value);
  const cut = digits.length - (places - 3);
  const thousandths = Number(digits.slice(0, cut)) + (Number(digits[cut]) >= 5 ? 1 : 0);
  return String(Math.sign(value) * thousandths / 1000);
}

/** Use a target and tolerance when rounded endpoints would hide either number. */
export function expectedRange({ value, tolerance }: Expected) {
  if (tolerance === undefined) return formatNumber(value);
  const low = formatNumber(value - tolerance);
  const high = formatNumber(value + tolerance);
  if (low === high || tolerance < halfDisplayIncrement || (value !== 0 && Math.abs(value) < halfDisplayIncrement)) {
    return `${formatNumber(value)} ± ${formatNumber(tolerance)}`;
  }
  return `${low}–${high}`;
}

/** Abbreviate only the marks on the ruler. The measured number and unit
 * always use the full quantity. */
export function gaugeMark(value: number) {
  const magnitude = Math.abs(value);
  if (magnitude < 10_000) return formatNumber(value);
  const [scale, prefix] = magnitude >= 1e12 ? [1e12, 'T'] as const
    : magnitude >= 1e9 ? [1e9, 'G'] as const
    : magnitude >= 1e6 ? [1e6, 'M'] as const : [1e3, 'k'] as const;
  return Number((value / scale).toPrecision(3)) + prefix;
}

/** Matches domain.Quantity.Convert for the alternate units offered on the keypad. */
export function readingIn(quantity: Quantity, target: Unit): number | null {
  if (quantity.unit === target) return quantity.value;
  if (unitSpecs[quantity.unit].dimension !== unitSpecs[target].dimension) return null;
  switch (target) {
    case 'psig': return quantity.value / 6.894757293168;
    case 'kPa': return quantity.value * 6.894757293168;
    case 'Pa': return quantity.value * 249.08891;
    case 'inWC': return quantity.value / 249.08891;
    case 'degF': return quantity.value * 9 / 5 + 32;
    case 'degC': return (quantity.value - 32) * 5 / 9;
    default: return null;
  }
}

type Expected = NonNullable<StoredStepCard['expected']>;

/** A tolerance is a difference. In particular it never takes the Fahrenheit offset. */
export function expectedIn(source: Expected, unit: Unit): Expected | null {
  if (source.unit === unit) return source;
  const value = readingIn(source, unit);
  if (value === null) return null;
  if (source.tolerance === undefined) return { unit, value };
  const tolerance = unit === 'degC' ? source.tolerance * 5 / 9
    : unit === 'degF' ? source.tolerance * 9 / 5
    : readingIn({ unit: source.unit, value: source.tolerance }, unit);
  return tolerance === null ? null : { unit, value, tolerance };
}

/** Keep the whole dial in one unit, but judge the value on the server's original scale. */
export function readingGauge(source: StoredStepCard['expected'], reading: Quantity | null, scale?: Unit) {
  if (!source) return null;
  const expected = scale ? expectedIn(source, scale) ?? source : source;
  const tolerance = expected.tolerance ?? 0;
  const low = expected.value - tolerance;
  const high = expected.value + tolerance;
  const converted = reading ? readingIn(reading, expected.unit) : null;
  const span = Math.max(high - low, Math.abs(expected.value) * 0.25, 0.001);
  const rawMaximum = Math.max(0, high + span, converted ?? high);
  const rawMinimum = Math.min(0, low - span * 0.25, converted ?? low);
  const rawStep = (rawMaximum - rawMinimum) / 5;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = ([1, 2, 2.5, 4, 5, 10].find((factor) => factor * magnitude >= rawStep) ?? 10) * magnitude;
  const minimum = Math.floor(rawMinimum / step) * step;
  const maximum = minimum + Math.max(5, Math.ceil((rawMaximum - minimum) / step)) * step;
  const position = (value: number) => (value - minimum) / (maximum - minimum);
  const result = reading && compareToExpected(reading.value, reading.unit, source);
  const outside = result === 'below' || result === 'above';
  let status: string | null = result === 'within' ? readingText.within : null;
  let detail = status;
  if (outside && converted !== null) {
    const offset = Math.abs(converted - (result === 'below' ? low : high));
    const amount = offset < halfDisplayIncrement ? '0' : formatNumber(offset);
    const difference = readingText.difference(amount, unitLabel(expected.unit), result);
    status = difference.status;
    detail = difference.detail;
  }
  return {
    expected,
    minimum,
    maximum,
    expectedBand: [position(low), position(high)] as const,
    marker: converted === null ? null : position(converted),
    result,
    status,
    detail,
    outside,
  };
}

// The keypad parses this string again. A platform number formatter can round a
// small value to zero or add enough padding to exceed the 15-digit limit.
export function readingInputText(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Object.is(value, -0)) return '-0';
  const text = String(value);
  if (!text.includes('e')) return text;

  const { digits, places } = decimal(Math.abs(value));
  const sign = value < 0 ? '-' : '';
  if (places <= 0) return sign + digits + '0'.repeat(-places);
  return sign + '0.' + digits.padStart(places, '0');
}

/** Nudges the displayed reading without crossing the unit's physical bounds. */
export function adjustReading({ value, unit }: Quantity, direction: -1 | 1): string | null {
  if (!Number.isFinite(value)) return null;
  const [amount, factor] = unit === 'Pa' ? [5, 1] : unit === 'inWC' ? [1, 100] : [1, 1];
  const original = readingInputText(value);
  if (tooManyDigits(original)) return null;
  const decimals = Math.max(factor === 100 ? 2 : 0, original.split('.')[1]?.length ?? 0);
  const next = readingInputText(Number(((value * factor + direction * amount) / factor).toFixed(decimals)));
  return tooManyDigits(next) || checkReading(next, unit).kind === 'impossible' ? null : next;
}
