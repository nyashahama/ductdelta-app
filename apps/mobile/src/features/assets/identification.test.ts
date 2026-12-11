import { matchesScan } from './identification';

it('drops a scan match when either the manufacturer or model changes', () => {
  const scan = { manufacturer: { value: 'Aurora Comfort' }, model: { value: 'AR-48TC' } };
  expect(matchesScan(scan, ' Aurora Comfort ', 'ar-48tc')).toBe(true);
  expect(matchesScan(scan, 'Other', 'AR-48TC')).toBe(false);
  expect(matchesScan(scan, 'Aurora Comfort', 'AR-50')).toBe(false);
  expect(matchesScan(undefined, 'Aurora Comfort', 'AR-48TC')).toBe(false);
  expect(matchesScan({ ...scan, manufacturer: { value: null } }, '', 'AR-48TC')).toBe(false);
});
