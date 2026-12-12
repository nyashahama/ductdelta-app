import { act, renderHook } from '@testing-library/react-native';

import { useReadingInput } from './useReadingInput';

const mockGuard = jest.fn();
jest.mock('expo-router', () => ({
  usePreventRemove: (blocked: boolean, request: unknown) => mockGuard(blocked, request),
}));

const step = { kind: 'test' as const, seq: 3, title: 'Fan', step_number: 1, expected: { value: 5, unit: 'uF' as const } };
const lastGuard = () => mockGuard.mock.calls.at(-1)!;
const leave = async (repeat: () => void) => {
  expect(lastGuard()[0]).toBe(true);
  await act(async () => lastGuard()[1]({ repeat }));
};

it('waits for the last digit before leaving and ignores a late failure for an older digit', async () => {
  let old!: (ok: boolean) => void;
  let last!: (ok: boolean) => void;
  const save = jest.fn().mockReturnValueOnce(new Promise(resolve => { old = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { last = resolve; }));
  const { result } = await renderHook(() => useReadingInput(step, save, true));
  const repeat = jest.fn();
  await act(async () => {
    result.current.change('3.5', 'uF');
    result.current.change('3.56', 'uF');
  });
  await leave(repeat);
  expect(repeat).not.toHaveBeenCalled();
  expect(result.current.leaving).toBe('saving');
  expect(result.current.draft?.text).toBe('3.56');
  await act(async () => last(true));
  expect(repeat).toHaveBeenCalledTimes(1);
  expect(lastGuard()[0]).toBe(false);
  await act(async () => old(false));
  expect(result.current.draft).toBeUndefined();
  expect(result.current.retry).toBeUndefined();
  expect(repeat).toHaveBeenCalledTimes(1);
});

it('lets another view of the same visit update or clear a saved value', async () => {
  const save = jest.fn().mockResolvedValue(true);
  const { result, rerender } = await renderHook(({ saved }: { saved: string | null }) => {
    const input = useReadingInput(step, save, true);
    return { change: input.change, display: input.draft?.text ?? saved };
  }, { initialProps: { saved: null } });
  await act(async () => result.current.change('3.56', 'uF'));
  await rerender({ saved: '3.56' });
  expect(result.current.display).toBe('3.56');
  await rerender({ saved: '3.567' });
  expect(result.current.display).toBe('3.567');
  await rerender({ saved: null });
  expect(result.current.display).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it('keeps a failed edit on Back and retries the exact reading without leaving or sending it', async () => {
  const save = jest.fn().mockRejectedValueOnce(new Error('full')).mockResolvedValueOnce(true);
  const { result } = await renderHook(() => useReadingInput(step, save, true));
  const repeat = jest.fn();
  await act(async () => result.current.change('3.567', 'uF'));
  await leave(repeat);
  expect(result.current.leaving).toBe('failed');
  await act(async () => result.current.keep());
  expect(result.current.leaving).toBeNull();
  await act(async () => result.current.retry!());
  expect(save).toHaveBeenLastCalledWith({ cardSeq: 3, text: '3.567', unit: 'uF', expected: step.expected, cardTitle: 'Fan', stepNumber: 1 });
  expect(repeat).not.toHaveBeenCalled();
  expect(lastGuard()[0]).toBe(false);
});

it('releases the exact blocked action only after explicit discard', async () => {
  const save = jest.fn().mockResolvedValue(false);
  const { result } = await renderHook(() => useReadingInput(step, save, true));
  const repeat = jest.fn();
  await act(async () => result.current.change('', 'uF'));
  await leave(repeat);
  expect(result.current.leaving).toBe('failed');
  await act(async () => result.current.discard());
  expect(lastGuard()[0]).toBe(false);
  expect(repeat).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(1);
});

it('does not let an earlier failure intercept a new check or denied visit', async () => {
  const save = jest.fn().mockResolvedValue(false);
  const { result, rerender } = await renderHook(
    ({ seq, active }: { seq: number; active: boolean }) => useReadingInput({ ...step, seq }, save, active),
    { initialProps: { seq: 3, active: true } },
  );
  await act(async () => result.current.change('3.5', 'uF'));
  expect(result.current.retry).toBeDefined();
  await rerender({ seq: 3, active: false });
  expect(lastGuard()[0]).toBe(false);
  await rerender({ seq: 8, active: true });
  expect(result.current.retry).toBeUndefined();
  expect(result.current.draft).toBeUndefined();
  expect(lastGuard()[0]).toBe(false);
});
