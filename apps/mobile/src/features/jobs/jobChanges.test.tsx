import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import JobDetailScreen from '@/app/job/[id]/index';

const mockSubmit = jest.fn();
const mockToast = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockRefetch = jest.fn();
jest.mock('expo-router', () => ({
  useIsFocused: () => true, Stack: { Screen: () => null }, useLocalSearchParams: () => ({ id: 'job' }),
  router: { back: () => mockBack(), canGoBack: () => false, replace: (path: string) => mockReplace(path) },
}));
jest.mock('@/api/ids', () => ({ uuidv7: () => 'mutation' }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ engine: { submit: mockSubmit } }) }));
jest.mock('@/features/jobs/useJobScreen', () => ({
  useJobScreen: () => ({
    view: { job: { id: 'job', version: 2, status: 'open', reported_fault: 'No cooling' } },
    actions: { mine: true, open: true, identify: true, cancel: true },
    query: { refetch: mockRefetch, isRefetching: false },
  }),
}));
jest.mock('@/features/assets/AssetPicker', () => {
  const { Button } = jest.requireActual('react-native');
  return { AssetPicker: ({ visible, onPick }: { visible: boolean; onPick: (asset: { id: string }) => void }) =>
    visible ? <Button title="Select unit" onPress={() => { onPick({ id: 'unit' }); onPick({ id: 'unit' }); }} /> : null };
});
jest.mock('@/features/assets/siteDraft', () => ({ useSiteDrafts: () => ({}) }));
jest.mock('@/features/fix/repairIndex', () => ({ useRepairIndex: () => null }));
jest.mock('@/features/sync/SyncBanner', () => ({ SyncBanner: () => null }));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
jest.mock('@/ui/Feedback', () => ({ useToast: () => mockToast }));
jest.mock('@/ui/Photo', () => ({ Photo: () => null }));
jest.mock('@/ui/Sheet', () => ({
  Sheet: ({ visible, children, footer }: { visible: boolean; children: ReactNode; footer: ReactNode }) =>
    visible ? <>{children}{footer}</> : null,
}));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSubmit.mockReset();
});

it('accepts one unit per selection even when the picker fires twice before it closes', async () => {
  mockSubmit.mockResolvedValue({ state: 'applied' });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('choose-asset'));
  await fireEvent.press(screen.getByText('Select unit'));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({
    path: '/v1/jobs/job', method: 'PATCH', ifMatch: '"2"', body: { asset_id: 'unit' },
  }), 'local');
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it('leaves unit selection available after a local write fails', async () => {
  mockSubmit.mockRejectedValue(new Error('database full'));
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByTestId('choose-asset'));
  await fireEvent.press(screen.getByText('Select unit'));
  expect(mockToast).toHaveBeenCalledWith(expect.stringMatching(/couldn’t save the unit/i), 'warning');
  expect(mockRefetch).not.toHaveBeenCalled();
  mockSubmit.mockResolvedValue({ state: 'applied' });
  await fireEvent.press(screen.getByTestId('choose-asset'));
  await fireEvent.press(screen.getByText('Select unit'));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it('keeps a failed cancellation on screen and returns to Day after a successful retry from a direct link', async () => {
  mockSubmit.mockRejectedValueOnce(new Error('database full')).mockResolvedValueOnce({ state: 'queued' });
  await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByText('Manage job'));
  await fireEvent.press(screen.getByText('Cancel job'));
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  expect(screen.getByText(/couldn’t save the cancellation/i)).toBeTruthy();
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockBack).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  expect(mockSubmit).toHaveBeenCalledTimes(2);
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it('never leaves the next visit when an earlier cancellation finishes writing', async () => {
  let complete!: () => void;
  mockSubmit.mockReturnValue(new Promise(resolve => { complete = () => resolve({ state: 'queued', reason: 'sending' }); }));
  const view = await render(<JobDetailScreen />);
  await fireEvent.press(screen.getByText('Manage job'));
  await fireEvent.press(screen.getByText('Cancel job'));
  await fireEvent.press(screen.getByTestId('confirm-cancel'));
  await view.unmount();
  await act(async () => { complete(); });
  expect(mockBack).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({ path: '/v1/jobs/job/cancel' }), 'local');
});
