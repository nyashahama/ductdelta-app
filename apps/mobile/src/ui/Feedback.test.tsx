import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { ToastProvider, useToast } from './Feedback';

let mockPath = '/sync/attention';
jest.mock('expo-router', () => ({ usePathname: () => mockPath }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({ createAnimatedComponent: (component: unknown) => component }));
jest.mock('./Icon', () => ({ Icon: () => null }));
jest.mock('./haptics', () => ({ haptics: { success: jest.fn() } }));

function Actions() {
  const toast = useToast();
  return <>
    <Text onPress={() => toast('Change discarded')}>Discard</Text>
    <Text onPress={() => toast('Job cancelled', 'success', 'next')}>Cancel job</Text>
  </>;
}

const provider = () => <ToastProvider><Actions /></ToastProvider>;

it('clears a confirmation before it can cover another screen and keeps it cleared on return', async () => {
  mockPath = '/sync/attention';
  const view = await render(provider());
  await fireEvent.press(screen.getByText('Discard'));
  expect(screen.getByText('Change discarded')).toBeVisible();
  mockPath = '/me';
  await view.rerender(provider());
  expect(screen.queryByText('Change discarded')).toBeNull();
  mockPath = '/sync/attention';
  await view.rerender(provider());
  expect(screen.queryByText('Change discarded')).toBeNull();
});

it('allows the destination to confirm a job action once', async () => {
  mockPath = '/job/32';
  const view = await render(provider());
  await fireEvent.press(screen.getByText('Cancel job'));
  expect(screen.queryByText('Job cancelled')).toBeNull();
  mockPath = '/';
  await view.rerender(provider());
  expect(screen.getByText('Job cancelled')).toBeVisible();
  mockPath = '/me';
  await view.rerender(provider());
  expect(screen.queryByText('Job cancelled')).toBeNull();
});
