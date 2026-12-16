import { act, renderHook } from '@testing-library/react-native';

import { usePullRefresh } from './usePullRefresh';

it('shows a single spinner only for a pull and clears it when the requested refresh finishes', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const fetch = jest.fn(() => pending);
  const view = await renderHook(() => usePullRefresh(fetch));
  void fetch(); // Background refresh
  await view.rerender({});
  expect(view.result.current.refreshing).toBe(false);
  await act(() => { void view.result.current.onRefresh(); });
  expect(view.result.current.refreshing).toBe(true);
  await act(() => { void view.result.current.onRefresh(); });
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => { finish(); await pending; });
  expect(view.result.current.refreshing).toBe(false);
});
