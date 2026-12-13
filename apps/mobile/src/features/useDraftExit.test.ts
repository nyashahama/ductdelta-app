import { act, renderHook } from '@testing-library/react-native';
import { useLayoutEffect } from 'react';

import { back, dispatch, isBlocked, reportBlockedBack } from './draftNavigation.testutil';
import { useDraftExit } from './useDraftExit';

jest.mock('expo-router', () => jest.requireActual('./draftNavigation.testutil').routerHooks);

beforeEach(() => { jest.clearAllMocks(); });

type State = { draft?: object; status: 'saving' | 'saved' | 'clean' };

async function finishWrite(from: object, next: State) {
  const view = await renderHook(({ draft, status }: State) => {
    useDraftExit(draft, status, jest.fn());
    // Expo reports the previously blocked Back in the layout pass. The
    // regular usePreventRemove callback now sees the guard switched off.
    useLayoutEffect(() => {
      if (status !== 'saving' && !isBlocked()) reportBlockedBack();
    }, [status]);
  }, { initialProps: { draft: from, status: 'saving' } as State });
  expect(isBlocked()).toBe(true);
  await view.rerender(next);
  expect(isBlocked()).toBe(false);
  return view;
}

it.each(['saved', 'clean'] as const)('continues Back once if its draft became %s in the same commit', async status => {
  const draft = {};
  await finishWrite(draft, { draft, status });
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith(back);
});

it('drops a late Back when a new draft replaced the protected one', async () => {
  await finishWrite({}, { draft: {}, status: 'saved' });
  expect(dispatch).not.toHaveBeenCalled();
});

it('drops a late Back when the visit is no longer available', async () => {
  const draft = {};
  const view = await finishWrite(draft, { status: 'clean' });
  await view.rerender({ draft, status: 'saved' });
  expect(dispatch).not.toHaveBeenCalled();
});

it('honours Keep editing even when the same write succeeds later', async () => {
  const draft = {};
  const { result, rerender } = await renderHook((status: 'saving' | 'saved') =>
    useDraftExit(draft, status, jest.fn()), { initialProps: 'saving' as const });
  await act(async () => reportBlockedBack());
  expect(result.current.leaving).toBe('saving');
  await act(async () => result.current.keep());
  await rerender('saved');
  expect(dispatch).not.toHaveBeenCalled();
});
