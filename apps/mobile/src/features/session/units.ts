import type { Unit } from '@/api/schemas';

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

export type ReadingCheck =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'impossible'; range: [number, number] }
  | { kind: 'unusual'; range: [number, number] }
  | { kind: 'ok' };

/** Parses what the technician typed on the reading pad. */
export function parseReading(text: string): number | null {
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function checkReading(text: string, unit: Unit): ReadingCheck {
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

export type ExpectedRange = { low: number; high: number; unit: Unit };

/** Where a reading sits against the card's expected value, for display only. */
export function compareToExpected(
  value: number,
  unit: Unit,
  expected: { value: number; unit: Unit; tolerance?: number } | null | undefined,
): 'below' | 'within' | 'above' | null {
  if (!expected || expected.unit !== unit || expected.tolerance === undefined) {
    return null;
  }
  if (value < expected.value - expected.tolerance) {
    return 'below';
  }
  if (value > expected.value + expected.tolerance) {
    return 'above';
  }
  return 'within';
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
      const digits = text.replace(/[-.]/g, '');
      if (digits.length >= 9) {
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

export function formatNumber(value: number): string {
  if (Number.isInteger(value)) {
    return String(value);
  }
  return String(Math.round(value * 1000) / 1000);
}
