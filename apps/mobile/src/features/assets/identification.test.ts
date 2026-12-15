import { matchesScan, sameUnit } from './identification';

it('drops a scan match when either the manufacturer or model changes', () => {
  const scan = { manufacturer: { value: 'Aurora Comfort' }, model: { value: 'AR-48TC' } };
  expect(matchesScan(scan, ' Aurora Comfort ', 'ar-48tc')).toBe(true);
  expect(matchesScan(scan, 'Other', 'AR-48TC')).toBe(false);
  expect(matchesScan(scan, 'Aurora Comfort', 'AR-50')).toBe(false);
  expect(matchesScan(undefined, 'Aurora Comfort', 'AR-48TC')).toBe(false);
  expect(matchesScan({ ...scan, manufacturer: { value: null } }, '', 'AR-48TC')).toBe(false);
});

it('identifies a unit only by its full make and exact, non-empty serial', () => {
  const unit = { manufacturer_text: 'Aurora Comfort', serial: 'Ac23' };
  expect(sameUnit(unit, ' aurora comfort ', ' Ac23 ')).toBe(true);
  expect(sameUnit(unit, 'Aurora', 'Ac23')).toBe(false);
  expect(sameUnit(unit, 'Aurora Comfort', 'AC23')).toBe(false);
  expect(sameUnit(unit, 'Aurora Comfort', 'Ac2')).toBe(false);
  expect(sameUnit({ ...unit, serial: null }, 'Aurora Comfort', '')).toBe(false);
});
