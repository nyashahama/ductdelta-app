import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import NewJob from '@/app/job/new';

const mockSubmit = jest.fn();
const mockToast = jest.fn();
const mockReplace = jest.fn();
let mockOnline = true;
jest.mock('expo-router', () => ({ router: { replace: (route: unknown) => mockReplace(route) }, useIsFocused: () => true }));
jest.mock('@/api/ids', () => ({ uuidv7: () => 'new-job' }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ engine: { submit: mockSubmit } }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/ui/Feedback', () => ({ useToast: () => mockToast }));
jest.mock('@/features/assets/SitePicker', () => ({ SitePicker: () => null }));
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
  mockOnline = true;
  mockSubmit.mockReset().mockResolvedValue({ state: 'queued', reason: 'sending' });
});

function openForm() {
  return render(<QueryClientProvider client={new QueryClient()}><NewJob /></QueryClientProvider>);
}

it.each([true, false])('adds and removes common issues without losing customer details (online %s)', async online => {
  mockOnline = online;
  if (!online) mockSubmit.mockResolvedValue({ state: 'queued', reason: 'offline' });
  await openForm();
  const field = screen.getByTestId('reported-fault');
  await fireEvent.changeText(field, 'Only upstairs');
  await fireEvent.press(screen.getByText('Poor airflow'));
  expect(field).toHaveDisplayValue('Only upstairs\nPoor airflow');
  await fireEvent.press(screen.getByText('Unusual noise'));
  await fireEvent.press(screen.getByText('Poor airflow'));
  expect(field).toHaveDisplayValue('Only upstairs\nUnusual noise');
  await fireEvent.press(screen.getByTestId('create-job'));
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({
    body: { id: 'new-job', reported_fault: 'Only upstairs\nUnusual noise' },
  }), 'local');
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockToast).not.toHaveBeenCalled();
});

it('never truncates a full report to insert a shortcut', async () => {
  await openForm();
  const field = screen.getByTestId('reported-fault');
  const fault = 'a'.repeat(2000);
  await fireEvent.changeText(field, fault);
  await fireEvent.press(screen.getByText('Not cooling'));
  expect(field).toHaveDisplayValue(fault);
  expect(screen.getByText(/2,000/)).toBeTruthy();
});

it('does not pull the technician away from another screen when saving finishes late', async () => {
  let complete!: () => void;
  mockSubmit.mockReturnValue(new Promise(resolve => { complete = () => resolve({ state: 'applied' }); }));
  const view = await openForm();
  await fireEvent.press(screen.getByTestId('create-job'));
  expect(screen.getByTestId('create-job')).toBeDisabled();
  await view.unmount();
  await act(async () => { complete(); });
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
});
