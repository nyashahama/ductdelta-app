import { act, renderHook } from '@testing-library/react-native';

import { useCanEditFix } from './useCanEditFix';

it('closes the edit window on an open screen and replaces the timer when switching records', async () => {
  jest.useFakeTimers();
  try {
    const tech = { id: 'author', role: 'tech' as const };
    const fix = { confirmed_by: tech.id, editable_until: new Date(Date.now() + 1000).toISOString() };
    const view = await renderHook((record: typeof fix) => useCanEditFix(record, tech), { initialProps: fix });
    expect(view.result.current).toBe(true);
    const later = { ...fix, editable_until: new Date(Date.now() + 2000).toISOString() };
    await view.rerender(later);
    await act(async () => { await jest.advanceTimersByTimeAsync(1500); });
    expect(view.result.current).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    expect(view.result.current).toBe(false);
    await view.unmount();
  } finally {
    jest.useRealTimers();
  }
});
