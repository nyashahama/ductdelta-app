import { renderHook } from '@testing-library/react-native';
import { BackHandler } from 'react-native';

import { useDismissOnBack } from './useDismissOnBack';

jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));

it('consumes Android Back only while an in-place view is open', async () => {
  const dismiss = jest.fn();
  const remove = jest.fn();
  const hardware = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove });
  try {
    const screen = await renderHook((open: boolean) => useDismissOnBack(open, dismiss), { initialProps: false });
    expect(hardware).not.toHaveBeenCalled();
    await screen.rerender(true);
    const back = hardware.mock.calls.find(([name]) => name === 'hardwareBackPress')?.[1];
    expect(back?.({ type: 'hardwareBackPress', timeStamp: 1 })).toBe(true);
    expect(dismiss).toHaveBeenCalledTimes(1);
    await screen.rerender(false);
    expect(remove).toHaveBeenCalledTimes(1);
    await screen.rerender(true);
    await screen.unmount();
    expect(remove).toHaveBeenCalledTimes(2);
  } finally {
    hardware.mockRestore();
  }
});
