import { act, renderHook } from '@testing-library/react-native';

import type { Quantity } from '@/api/schemas';

import { useReadingDial } from './useReadingDial';

it('applies every press before the next render and waits to record the reviewed quantity', async () => {
  const change = jest.fn();
  const record = jest.fn();
  const { result, rerender } = await renderHook((q: Quantity) => useReadingDial(q, change),
    { initialProps: { value: 2.1, unit: 'uF' } as Quantity });
  const first = result.current;
  await act(async () => {
    first.adjust(1);
    first.adjust(1);
    first.adjust(1);
    first.submit(record);
  });
  expect(change.mock.calls).toEqual([['3.1', 'uF'], ['4.1', 'uF'], ['5.1', 'uF']]);
  expect(record).not.toHaveBeenCalled();
  await rerender({ value: 5.1, unit: 'uF' });
  first.submit(record);
  expect(record).not.toHaveBeenCalled();
  result.current.submit(record);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith({ value: 5.1, unit: 'uF' });
});

it('resets for a changed step or unit and keeps the last valid reading at a limit', async () => {
  const change = jest.fn();
  const record = jest.fn();
  const { result, rerender } = await renderHook((q: Quantity | null) => useReadingDial(q, change),
    { initialProps: { value: 0.15, unit: 'inWC' } as Quantity | null });
  result.current.adjust(-1);
  result.current.adjust(-1);
  expect(change.mock.calls).toEqual([['0.14', 'inWC'], ['0.13', 'inWC']]);
  await rerender(null);
  result.current.adjust(1);
  result.current.submit(record);
  expect(record).not.toHaveBeenCalled();
  await rerender({ value: 1e12, unit: 'ohm' });
  result.current.adjust(1);
  expect(change).toHaveBeenCalledTimes(2);
  result.current.submit(record);
  expect(record).toHaveBeenCalledWith({ value: 1e12, unit: 'ohm' });
  result.current.adjust(-1);
  expect(change).toHaveBeenLastCalledWith('999999999999', 'ohm');
});
