import { quantityText } from './format';

it('keeps a precise reading on a report and shows the company equivalent when units differ', () => {
  expect(quantityText({ value: 0.00001234, unit: 'A' })).toBe('0.00001234 A');
  expect(quantityText({ value: 68, unit: 'degF' }, 'metric')).toBe('68 °F (20 °C)');
  expect(quantityText({ value: 165, unit: 'Pa' }, 'imperial')).toBe('165 Pa (0.66 in. WC)');
  expect(quantityText({ value: 10, unit: 'psig' }, 'metric')).toBe('10 psig (68.9 kPa)');
  expect(quantityText({ value: 24.621, unit: 'degC' }, 'metric')).toBe('24.621 °C');
});
