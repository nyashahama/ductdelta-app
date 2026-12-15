import { renderHook } from '@testing-library/react-native';
import { Platform, type ViewInstance } from 'react-native';

import { useNewEntry } from './useNewEntry';

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('shows a new Android entry after the scroll range grows and leaves later edits in place', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.useFakeTimers();
  const tile = {} as ViewInstance;
  let limit = 140;
  let offset = 140;
  const view = await renderHook((count: number) => useNewEntry(count, target => {
    if (target === tile) offset = Math.min(limit, 177);
  }), { initialProps: 0 });
  view.result.current.current = tile;
  await view.rerender(1);
  // Android applies scroll commands before mounting the taller content.
  limit = 236;
  await view.rerender(1);
  jest.advanceTimersByTime(32);
  expect(offset).toBe(177);
  offset = 40;
  await view.rerender(1);
  jest.advanceTimersByTime(32);
  expect(offset).toBe(40);
});

it('skips an Android row or warning that disappeared before it could be shown', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.useFakeTimers();
  const reveal = jest.fn();
  const initialProps = { count: 1, warning: false };
  const view = await renderHook(({ count, warning }: typeof initialProps) => useNewEntry(count, reveal, warning), { initialProps });
  await view.rerender({ count: 2, warning: false });
  await view.rerender({ count: 1, warning: false });
  jest.advanceTimersByTime(32);
  expect(reveal).not.toHaveBeenCalled();
  await view.rerender({ count: 1, warning: true });
  await view.unmount();
  jest.advanceTimersByTime(32);
  expect(reveal).not.toHaveBeenCalled();
});
