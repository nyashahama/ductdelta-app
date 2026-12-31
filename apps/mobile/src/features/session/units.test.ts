import { adjustReading, checkReading, compareToExpected, compatibleUnits, expectedIn, expectedRange, formatNumber, gaugeMark, preferredUnit, parseReading, pressKey, readingGauge, readingInputText } from './units';

describe('reading checks mirror internal/domain/reading.go', () => {
  it.each([
    ['', 'VAC', 'empty'],
    ['-', 'VAC', 'empty'],
    ['1.2.3', 'VAC', 'invalid'],
    ['24.6', 'VAC', 'ok'],
    ['660', 'VAC', 'ok'],
    ['661', 'VAC', 'unusual'],
    ['15000', 'VAC', 'unusual'],
    ['15001', 'VAC', 'impossible'],
    ['-1', 'VAC', 'impossible'],
    ['-14.7', 'psig', 'ok'],
    ['-14.8', 'psig', 'impossible'],
    ['-460', 'degF', 'impossible'],
    ['-100', 'degF', 'unusual'],
    ['120', 'percent', 'unusual'],
    ['151', 'percent', 'impossible'],
  ] as const)('%s %s is %s', (text, unit, kind) => {
    expect(checkReading(text, unit).kind).toBe(kind);
  });

  it('reports the range a reading falls outside', () => {
    expect(checkReading('700', 'VAC')).toEqual({ kind: 'unusual', range: [0, 660] });
    expect(checkReading('20000', 'VAC')).toEqual({ kind: 'impossible', range: [0, 15000] });
  });

  it('parses only plain decimals', () => {
    expect(parseReading('.5')).toBe(0.5);
    expect(parseReading('-0.25')).toBe(-0.25);
    expect(parseReading('3.')).toBe(3);
    expect(parseReading('1e3')).toBeNull();
    expect(parseReading('0x10')).toBeNull();
    expect(parseReading(' 4')).toBeNull();
  });
});

describe('compatible units share a dimension', () => {
  it.each([
    ['24', 'VDC', 'VAC', 'incompatible'],
    ['24', 'A', 'uF', 'incompatible'],
    ['0.3', 'inWC', 'Pa', 'ok'],
    ['700', 'VAC', 'VAC', 'unusual'],
    ['700', 'VAC', 'VDC', 'incompatible'],
  ] as const)('checks %s %s against a %s card', (text, actual, expected, kind) => {
    expect(checkReading(text, actual, expected).kind).toBe(kind);
  });

  it('offers the other pressure and temperature scales', () => {
    expect(compatibleUnits('psig')).toEqual(['psig', 'kPa']);
    expect(compatibleUnits('degF')).toEqual(['degF', 'degC']);
    expect(compatibleUnits('inWC')).toEqual(['inWC', 'Pa']);
    expect(compatibleUnits('uF')).toEqual(['uF']);
  });
});

describe('expected value comparison', () => {
  const expected = { value: 24, unit: 'VAC' as const, tolerance: 2 };

  it('places a reading against the tolerance band', () => {
    expect(compareToExpected(21.9, 'VAC', expected)).toBe('below');
    expect(compareToExpected(22, 'VAC', expected)).toBe('within');
    expect(compareToExpected(26, 'VAC', expected)).toBe('within');
    expect(compareToExpected(26.1, 'VAC', expected)).toBe('above');
  });

  it.each([
    [9_000_000.01, 0.12, 9_000_000.13, 'within'],
    [9_000_000.01, 0.12, 9_000_000.13000001, 'above'],
    [9_000_000.05, 0.01, 9_000_000.04, 'within'],
    [1e12, 0.01, 999_999_999_999.99, 'within'],
    [1e12, 0.119999, 999_999_999_999.88, 'below'],
    [0.1, 0.000999999, 0.101, 'within'],
    [0.1, 0.000999998, 0.101, 'above'],
  ] as const)('checks %s ± %s Ω against %s Ω', (value, tolerance, reading, status) => {
    expect(compareToExpected(reading, 'ohm', { value, unit: 'ohm', tolerance })).toBe(status);
  });

  it('says nothing without a tolerance or for another unit', () => {
    expect(compareToExpected(24, 'VAC', { value: 24, unit: 'VAC' })).toBeNull();
    expect(compareToExpected(24, 'VDC', expected)).toBeNull();
    expect(compareToExpected(24, 'VAC', null)).toBeNull();
  });

  it('withholds a verdict for an invalid comparison', () => {
    expect(compareToExpected(NaN, 'VAC', expected)).toBeNull();
    expect(compareToExpected(24, 'VAC', { ...expected, value: Infinity })).toBeNull();
    expect(compareToExpected(24, 'VAC', { ...expected, tolerance: Infinity })).toBeNull();
    expect(compareToExpected(24, 'VAC', { ...expected, tolerance: -1 })).toBeNull();
  });
});

describe('reading pad keys', () => {
  const type = (keys: string[]) => keys.reduce(pressKey, '');

  it('accepts the full resistance range without dropping any zeroes', () => {
    const resistance = type([...String(1e12)]);
    expect(resistance).toBe('1000000000000');
    expect(checkReading(resistance, 'ohm').kind).toBe('unusual');
    expect(checkReading(pressKey(resistance, '0'), 'ohm').kind).toBe('impossible');
  });

  it('retains a small nonzero value and makes excess digits visible without recording a prefix', () => {
    expect(parseReading(type([...'0.000000001']))).toBe(1e-9);
    const excess = type([...'0.12345678901234567']);
    expect(excess).toBe('0.123456789012345');
    expect(parseReading(excess)).toBeNull();
    expect(checkReading(excess, 'uF').kind).toBe('invalid');
    expect(parseReading(pressKey(excess, 'back'))).toBe(0.12345678901234);
  });

  it('builds decimals and signs', () => {
    expect(type(['2', '4', '.', '6'])).toBe('24.6');
    expect(type(['.', '5'])).toBe('0.5');
    expect(type(['sign', '.', '5'])).toBe('-0.5');
    expect(type(['3', 'sign'])).toBe('-3');
    expect(type(['3', 'sign', 'sign'])).toBe('3');
  });

  it('ignores a second decimal point and leading zeros', () => {
    expect(type(['1', '.', '.', '2'])).toBe('1.2');
    expect(type(['0', '7'])).toBe('7');
    expect(type(['sign', '0', '7'])).toBe('-7');
  });

  it('deletes a digit and ignores an unknown key', () => {
    expect(type(['1', '2', 'back'])).toBe('1');
    expect(type(['back'])).toBe('');
    expect(type(['x'])).toBe('');
  });
});

describe('plain meter text', () => {
  it.each([
    '0', '-0', '0.000001', '0.0000001', '-0.00000001234567',
    '0.00000000000001', '1.000000000001', '999999999999.99', '1000000000000',
  ])('reopens %s without grouping, padding or scientific notation', (entered) => {
    const value = Number(entered);
    const text = readingInputText(value);
    expect(text).toBe(entered);
    expect(parseReading(text)).toBe(value);
  });

  it('preserves a signed tiny target in the label and the editable value', () => {
    expect(formatNumber(-1e-12)).toBe('-0.000000000001');
    expect(expectedRange({ value: -1e-12, tolerance: 1e-14, unit: 'VDC' }))
      .toBe('-0.000000000001 ± 0.00000000000001');
  });

  it('uses the missing reading symbol for nonfinite values', () => {
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(readingInputText(value)).toBe('—');
      expect(parseReading(readingInputText(value))).toBeNull();
      expect(adjustReading({ value, unit: 'VDC' }, 1)).toBeNull();
    }
  });
});

describe('formatNumber', () => {
  it('trims to three decimals', () => {
    expect(formatNumber(24)).toBe('24');
    expect(formatNumber(24.6)).toBe('24.6');
    expect(formatNumber(1 / 3)).toBe('0.333');
  });
});

describe('reading gauge', () => {
  it('keeps the six scale marks distinct for a large resistance without rounding the result', () => {
    const gauge = readingGauge({ value: 10.5, tolerance: 1.5, unit: 'ohm' }, { value: 1e12, unit: 'ohm' })!;
    expect(gauge.status).toBe('999999999988 Ω above range');
    expect(Array.from({ length: 6 }, (_, i) => gaugeMark(gauge.minimum + (gauge.maximum - gauge.minimum) * i / 5)))
      .toEqual(['0', '200G', '400G', '600G', '800G', '1T']);
    expect(gaugeMark(24.5)).toBe('24.5');
    expect(gaugeMark(135000)).toBe('135k');
    expect(gaugeMark(4500000)).toBe('4.5M');
  });

  it('describes the direction and measured difference in full for the active visit', () => {
    const pressure = { value: 80, tolerance: 40, unit: 'Pa' as const };
    expect(readingGauge(pressure, { value: 165, unit: 'Pa' })?.detail).toBe('45 Pa above the expected range');
    expect(readingGauge(pressure, { value: 40, unit: 'Pa' })?.detail).toBe('Within range');
    expect(readingGauge(pressure, { value: 39.9999, unit: 'Pa' })?.detail).toBe('Less than 0.001 Pa below the expected range');
    expect(readingGauge(pressure, null)?.detail).toBeNull();
    expect(readingGauge(pressure, { value: 1, unit: 'VAC' })?.detail).toBeNull();
    const temperature = { value: 68, tolerance: 9, unit: 'degF' as const };
    expect(readingGauge(temperature, { value: 14, unit: 'degC' }, 'degC')?.detail).toBe('1 °C below the expected range');
  });

  it('shows the expected band and the reading relative to it on one scale', () => {
    const gauge = readingGauge({ value: 80, tolerance: 40, unit: 'Pa' }, { value: 165, unit: 'Pa' });
    expect(gauge).toMatchObject({ minimum: 0, maximum: 200, expectedBand: [0.2, 0.6], marker: 0.825, status: '45 Pa above range' });
  });

  it('does not infer a reading or compare an incompatible unit', () => {
    expect(readingGauge({ value: 80, tolerance: 40, unit: 'Pa' }, null)).toMatchObject({ marker: null, status: null });
    expect(readingGauge({ value: 80, tolerance: 40, unit: 'Pa' }, { value: 1, unit: 'VAC' })).toMatchObject({ marker: null, status: null });
  });

  it('compares a compatible alternate unit in the same calibration', () => {
    const gauge = readingGauge({ value: 80, tolerance: 40, unit: 'Pa' }, { value: 0.3, unit: 'inWC' });
    expect(gauge?.marker).toBeCloseTo(0.374);
    expect(gauge?.status).toBe('Within range');
  });
});

it('nudges a pressure reading by the dial increment without rounding unrelated measurements', () => {
  expect(adjustReading({ value: 165, unit: 'Pa' }, -1)).toBe('160');
  expect(adjustReading({ value: 1e-12, unit: 'VAC' }, 1)).toBe('1.000000000001');
  expect(adjustReading({ value: 165, unit: 'Pa' }, 1)).toBe('170');
  expect(adjustReading({ value: 0.12345, unit: 'inWC' }, 1)).toBe('0.13345');
  expect(adjustReading({ value: 0.000001, unit: 'VAC' }, -1)).toBeNull();
});

describe('a repair recheck in a compatible unit', () => {
  it.each([
    [68, 'degF', 20, 'degC', 'within'],
    [18, 'degC', 68, 'degF', 'below'],
    [1, 'inWC', 249.08891, 'Pa', 'within'],
    [250, 'Pa', 1, 'inWC', 'above'],
    [100, 'psig', 689.4757293168, 'kPa', 'within'],
    [690, 'kPa', 100, 'psig', 'above'],
    [26.0000000001, 'VAC', 26, 'VAC', 'within'],
  ] as const)('compares %s %s with %s %s on the same scale', (value, unit, target, expectedUnit, result) => {
    const expected = { value: target, unit: expectedUnit, tolerance: 0 };
    expect(compareToExpected(value, unit, expected)).toBe(result);
    expect(readingGauge(expected, { value, unit })?.outside).toBe(result !== 'within');
  });
});

describe('the company display units', () => {
  it.each([
    ['degC', 'degF'], ['kPa', 'psig'], ['Pa', 'inWC'], ['uF', 'uF'], ['VAC', 'VAC'],
  ] as const)('starts %s or %s readings in the requested system', (metric, imperial) => {
    expect(preferredUnit(metric, 'imperial')).toBe(imperial);
    expect(preferredUnit(imperial, 'metric')).toBe(metric);
  });

  it('converts tolerances as differences and never changes the source card', () => {
    const expected = { value: 68, unit: 'degF' as const, tolerance: 9 };
    expect(expectedIn(expected, 'degC')).toEqual({ value: 20, unit: 'degC', tolerance: 5 });
    expect(expectedIn({ value: 20, unit: 'degC' }, 'degF')).toEqual({ value: 68, unit: 'degF' });
    expect(expectedIn(expected, 'VAC')).toBeNull();
    expect(expected).toEqual({ value: 68, unit: 'degF', tolerance: 9 });
    expect(expectedIn({ value: 1, tolerance: 0.1, unit: 'inWC' }, 'Pa')?.tolerance).toBeCloseTo(24.908891);
  });

  it('retains narrow tolerances without adding them to the target before conversion', () => {
    const fahrenheit = { unit: 'degF' as const, value: 68, tolerance: 9e-16 };
    expect(expectedIn(fahrenheit, 'degC')?.tolerance).toBe(9e-16 * 5 / 9);
    const celsius = { unit: 'degC' as const, value: -40, tolerance: 1e-16 };
    expect(expectedIn(celsius, 'degF')?.tolerance).toBe(1e-16 * 9 / 5);
    const pressure = { unit: 'kPa' as const, value: 10_000, tolerance: 1e-13 };
    expect(expectedIn(pressure, 'psig')?.tolerance).toBe(1e-13 / 6.894757293168);
  });

  it('distinguishes zero tolerance, no tolerance and a band narrower than the display increment', () => {
    const reference = { value: 1e12, unit: 'ohm' as const };
    expect(expectedRange(reference)).toBe('1000000000000');
    expect(expectedRange({ ...reference, tolerance: 0 })).toBe('1000000000000 ± 0');
    expect(expectedRange({ ...reference, tolerance: 0.00001 })).toBe('1000000000000 ± 0.00001');
    const temperature = expectedIn({ value: 68, unit: 'degF', tolerance: 0.00018 }, 'degC');
    expect(temperature && expectedRange(temperature)).toBe('20 ± 0.0001');
  });

  it('rounds decimal labels away from zero on either side of the scale', () => {
    expect(formatNumber(-1.2345)).toBe('-1.235');
    expect(formatNumber(0.5005)).toBe('0.501');
    expect(formatNumber(-0.0005)).toBe('-0.001');
  });

  it('puts the dial and delta in meter units but applies the original server boundary', () => {
    const expected = { value: 68, unit: 'degF' as const, tolerance: 9 };
    expect(readingGauge(expected, { value: 14, unit: 'degC' }, 'degC')).toMatchObject({
      status: '1 °C below range', expected: { value: 20, tolerance: 5, unit: 'degC' },
    });
    const tiny = { value: 1, unit: 'inWC' as const, tolerance: 0 };
    expect(readingGauge(tiny, { value: 249.0889101, unit: 'Pa' }, 'Pa')?.status).toBe('Within range');
    expect(readingGauge(tiny, { value: 249.088911, unit: 'Pa' }, 'Pa')?.status).toBe('<0.001 Pa above range');
  });
});
