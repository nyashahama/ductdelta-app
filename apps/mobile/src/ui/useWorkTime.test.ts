import { act, renderHook } from '@testing-library/react-native';

import { useWorkCalendar } from './useWorkTime';

it('changes the visible workday overnight and when a different company signs in', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-31T21:59:51Z') });
  try {
    const view = await renderHook((zone: string) => useWorkCalendar(zone), { initialProps: 'Africa/Johannesburg' });
    expect(view.result.current.today).toContain('31 Dec');
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(view.result.current.today).toContain('1 Jan');
    await view.rerender('America/Los_Angeles');
    expect(view.result.current.today).toContain('31 Dec');
    expect(view.result.current.time(Date.now())).toBe('14:00');
    await view.unmount();
  } finally {
    jest.useRealTimers();
  }
});
