import { act, renderHook } from '@testing-library/react-native';

import { useSessionTools } from './useSessionTools';

type Check = { seq: number; kind: 'test' | 'ask' | 'inspect' | 'conclude' };
const first: Check = { seq: 2, kind: 'test' };

it('only resumes a saved measurement on its own check and stays closed once dismissed', async () => {
  const { result, rerender } = await renderHook(
    (props: { card: Check | null; draftSeq?: number }) => useSessionTools(props.card, true, props.draftSeq),
    { initialProps: { card: null } },
  );
  expect(result.current.sheet).toBeNull();
  await rerender({ card: first, draftSeq: 1 });
  expect(result.current.sheet).toBeNull();
  await rerender({ card: { ...first, kind: 'ask' }, draftSeq: 2 });
  expect(result.current.sheet).toBeNull();
  await rerender({ card: first, draftSeq: 2 });
  expect(result.current.sheet).toBe('reading');
  await act(async () => result.current.setSheet(null));
  await rerender({ card: first, draftSeq: 2 });
  expect(result.current.sheet).toBeNull();
});

it.each(['reading', 'text', 'feedback', 'skip', 'reject', 'differentFinding'] as const)(
  'closes %s when a second phone advances the step', async tool => {
    const { result, rerender } = await renderHook((card: Check) => useSessionTools(card, false), { initialProps: first });
    await act(async () => result.current.setSheet(tool));
    await rerender({ ...first });
    expect(result.current.sheet).toBe(tool);
    await rerender({ ...first, seq: 5 });
    expect(result.current.sheet).toBeNull();
  },
);

it('closes the editor but keeps unsent text from a question another device just answered', async () => {
  const { result, rerender } = await renderHook((card: Check | null) => useSessionTools(card, false),
    { initialProps: { seq: 7, kind: 'ask' } as Check | null });
  await act(async () => result.current.setSheet('text'));
  await act(async () => result.current.changeAnswer('It still clicks.'));
  expect(result.current.earlierAnswer).toBeNull();
  await rerender(null);
  expect(result.current.sheet).toBeNull();
  expect(result.current.earlierAnswer).toEqual({ step: 7, text: 'It still clicks.' });
  await rerender({ seq: 10, kind: 'inspect' });
  expect(result.current.earlierAnswer).toEqual({ step: 7, text: 'It still clicks.' });
  await act(async () => result.current.setSheet(null));
  expect(result.current.earlierAnswer).toBeNull();
  await act(async () => result.current.setSheet('text'));
  await rerender({ seq: 12, kind: 'ask' });
  expect(result.current.earlierAnswer).toBeNull();
});

it.each([['blank', '   '], ['dismissed', 'Door is open']])('does not reopen a %s answer', async (condition, text) => {
  const { result, rerender } = await renderHook((card: Check) => useSessionTools(card, false),
    { initialProps: { seq: 7, kind: 'inspect' } as Check });
  await act(async () => result.current.setSheet('text'));
  await act(async () => result.current.changeAnswer(text));
  if (condition === 'dismissed') await act(async () => result.current.setSheet(null));
  await rerender({ seq: 9, kind: 'ask' });
  expect(result.current.earlierAnswer).toBeNull();
});

it('keeps visit notes, evidence and the correction conflict view, but retires a photo answer', async () => {
  const { result, rerender } = await renderHook((card: Check) => useSessionTools(card, false), { initialProps: first });
  await rerender({ seq: 3, kind: 'inspect' });
  await act(async () => result.current.setCamera('answer'));
  expect(result.current.camera).toBe('answer');
  await rerender({ seq: 6, kind: 'inspect' });
  expect(result.current.camera).toBeNull();
  await act(async () => {
    result.current.setCamera('evidence');
    result.current.setSheet('note');
  });
  await rerender({ seq: 8, kind: 'ask' });
  expect(result.current.camera).toBe('evidence');
  expect(result.current.sheet).toBe('note');
  await act(async () => result.current.setSheet('correctPad'));
  await rerender({ seq: 11, kind: 'conclude' });
  expect(result.current.sheet).toBe('correctPad');
});
