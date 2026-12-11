import { equipmentName, jobStatusLook, percent, quantityText, relativeTime } from './format';

describe('format', () => {
  const now = new Date(2026, 11, 11, 15, 0, 0).getTime();

  it('describes recent times relatively', () => {
    expect(relativeTime(new Date(now - 20_000).toISOString(), now)).toBe('Just now');
    expect(relativeTime(new Date(now - 12 * 60_000).toISOString(), now)).toBe('12 min ago');
    expect(relativeTime(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe('3 h ago');
    expect(relativeTime(new Date(2026, 11, 10, 9, 0).toISOString(), now)).toBe('Yesterday');
    expect(relativeTime('not a date', now)).toBe('');
  });

  it('labels statuses and readings in plain words', () => {
    expect(jobStatusLook('in_progress').label).toBe('In progress');
    expect(quantityText({ value: 24.6, unit: 'VAC' })).toBe('24.6 V AC');
    expect(quantityText({ value: 68, unit: 'degF' })).toBe('68 °F');
    expect(percent(0.456)).toBe('46%');
    expect(equipmentName({ manufacturer_text: 'Fixture', model_text: 'Bench 4' })).toBe('Fixture Bench 4');
    expect(equipmentName(null)).toBeNull();
  });
});
