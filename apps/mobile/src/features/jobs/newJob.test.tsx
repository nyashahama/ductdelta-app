import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import NewJob from '@/app/job/new';
import { dispatch, isBlocked, reportBlockedBack } from '@/features/draftNavigation.testutil';
import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

const mockId = '01999724-7596-7707-8a20-fd53f31d5999';
let mockCache: Cache;

const mockSubmit = jest.fn();
const mockToast = jest.fn();
const mockReplace = jest.fn();
let mockOnline = true;
jest.mock('expo-router', () => ({
  router: { replace: (route: unknown) => mockReplace(route) }, useIsFocused: () => true,
  ...jest.requireActual('../draftNavigation.testutil').routerHooks,
}));
jest.mock('@/api/ids', () => ({ uuidv7: () => mockId }));
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ user: { id: 'tech' } }) }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ cache: mockCache, engine: { submit: mockSubmit } }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/ui/Feedback', () => ({ ...jest.requireActual('@/ui/Feedback'), useToast: () => mockToast }));
jest.mock('@/features/assets/SitePicker', () => ({ SitePicker: () => null }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => {
  const View = jest.requireActual('react-native').View;
  const transition = { duration: () => transition, reduceMotion: () => transition, springify: () => transition,
    damping: () => transition, stiffness: () => transition };
  return { createAnimatedComponent: (component: unknown) => component, View, SlideInDown: transition, ReduceMotion: { System: 'system' },
    useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}) };
});

beforeEach(async () => {
  jest.clearAllMocks();
  mockCache = new Cache(await prepare(nodeDatabase()), 'tech');
  await mockCache.putMeta(cacheOwnerKey, 'tech');
  mockOnline = true;
  mockSubmit.mockReset().mockResolvedValue({ state: 'queued', reason: 'sending' });
});

async function openForm() {
  const view = await render(<QueryClientProvider client={new QueryClient()}><NewJob /></QueryClientProvider>);
  await screen.findByTestId('reported-fault');
  return view;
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
    body: { id: mockId, reported_fault: 'Only upstairs\nUnusual noise' },
  }), 'local');
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockToast).not.toHaveBeenCalled();
});

it('preserves the latest keystrokes and both issue shortcuts when input arrives in one batch', async () => {
  await openForm();
  const field = screen.getByTestId('reported-fault');
  await act(async () => {
    await fireEvent.changeText(field, 'East wing');
    await fireEvent.press(screen.getByText('Poor airflow'));
    await fireEvent.press(screen.getByText('Unusual noise'));
  });
  const issue = 'East wing\nPoor airflow\nUnusual noise';
  expect(field).toHaveDisplayValue(issue);
  expect(await mockCache.newJobDraft()).toMatchObject({ fault: issue });
  await fireEvent.press(screen.getByTestId('create-job'));
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({
    body: { id: mockId, reported_fault: issue },
  }), 'local');
});

it('reads fresh site and issue data before showing a form reopened from Day', async () => {
  const previous = { id: mockId, site: null, fault: 'First description' };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(['new-job-draft', 'tech', 'form'], previous);
  await mockCache.saveNewJobDraft({ ...previous, fault: 'Latest measurements' });
  const view = await render(<QueryClientProvider client={client}><NewJob /></QueryClientProvider>);
  expect(await screen.findByTestId('reported-fault')).toHaveDisplayValue('Latest measurements');
  expect(mockSubmit).not.toHaveBeenCalled();
  await view.unmount();
  client.clear();
});

it('checks the latest saved description before clearing an older copy of the same draft', async () => {
  const draft = { id: mockId, site: null, fault: 'Only upstairs' };
  await mockCache.saveNewJobDraft(draft);
  await openForm();
  await fireEvent.press(screen.getByText('Start over'));
  const discard = await screen.findByText('Discard draft');
  const updated = { ...draft, fault: 'Upstairs, floor 4' };
  await mockCache.saveNewJobDraft(updated);
  await fireEvent.press(discard);
  expect(await mockCache.newJobDraft()).toEqual(updated);
  expect(screen.getByTestId('reported-fault')).toHaveDisplayValue(updated.fault);
  expect(screen.getByText(/draft changed/i)).toBeVisible();
  await fireEvent.press(screen.getByText('Start over'));
  await fireEvent.press(await screen.findByText('Discard draft'));
  expect(await mockCache.newJobDraft()).toBeNull();
  expect(screen.getByTestId('reported-fault')).toHaveDisplayValue('');
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('opens the saved job for review when foreground sync refuses it before the form closes', async () => {
  mockSubmit.mockResolvedValueOnce({ state: 'rejected', status: 409, message: 'Job already exists.' });
  await openForm();
  await fireEvent.changeText(screen.getByTestId('reported-fault'), 'Fan makes a noise at start');
  await fireEvent.press(screen.getByTestId('create-job'));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/job/[id]', params: { id: mockId } });
  expect(isBlocked()).toBe(false);
});

it('keeps the text after a failed write and recovers the saved copy without creating a job', async () => {
  const view = await openForm();
  const hint = () => screen.getByTestId('reported-fault').props.accessibilityHint;
  expect(hint()).toBe('Drafts stay on this phone');
  jest.spyOn(mockCache, 'saveNewJobDraft').mockRejectedValueOnce(new Error('disk full'));
  await fireEvent.changeText(screen.getByTestId('reported-fault'), 'Check the north room');
  const retry = await screen.findByRole('button', { name: /Draft not saved.*Retry/ });
  expect(hint()).toMatch(/keep this form open/i);
  expect(screen.getByTestId('create-job')).toBeEnabled();
  await fireEvent.press(retry);
  expect(await screen.findByText('Draft saved on this phone')).toBeTruthy();
  expect(hint()).toBe('Draft saved on this phone');
  await view.unmount();
  mockOnline = false;
  await openForm();
  expect(screen.getByTestId('reported-fault')).toHaveDisplayValue('Check the north room');
  expect(hint()).toBe('Draft saved on this phone');
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('intercepts Back until the issue is durable or the technician chooses to leave it', async () => {
  await openForm();
  const field = screen.getByTestId('reported-fault');
  await fireEvent.changeText(field, 'Rear unit leaks');
  await screen.findByText('Draft saved on this phone');
  jest.spyOn(mockCache, 'saveNewJobDraft').mockRejectedValueOnce(new Error('disk full'));
  await fireEvent.changeText(field, 'Rear unit leaks on floor 7');
  await screen.findByRole('button', { name: /Draft not saved.*Retry/ });
  expect(isBlocked()).toBe(true);
  await act(async () => reportBlockedBack());
  await fireEvent.press(screen.getByText('Keep editing'));
  expect(field).toHaveDisplayValue('Rear unit leaks on floor 7');
  expect(dispatch).not.toHaveBeenCalled();
  await act(async () => reportBlockedBack());
  await fireEvent.press(screen.getByText('Leave without saving'));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(isBlocked()).toBe(false);
  expect(await mockCache.newJobDraft()).toMatchObject({ fault: 'Rear unit leaks' });
  expect(mockSubmit).not.toHaveBeenCalled();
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
