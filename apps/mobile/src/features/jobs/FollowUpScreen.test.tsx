import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ApiError, ContractError, describeError } from '@/api/errors';
import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, type LocalStore } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import FollowUp from '@/app/job/[id]/follow-up';

import { FollowUpLink } from './FollowUpLink';
import { deletePlan, readPlan, savePlan, type PlanDraft } from './followUp';

let mockStore: LocalStore;
const mockPost = jest.fn();
const mockGet = jest.fn();
const mockCopy = jest.fn();
let mockOnline = true;
let mockFocused = true;
jest.mock('expo-clipboard', () => ({ setStringAsync: (...args: unknown[]) => mockCopy(...args) }));
const mockJob = { id: 'job', version: 5, status: 'open', asset_id: 'unit', assigned_to: 'me' };
const draft: PlanDraft = {
  version: 5, asset: 'unit', key: '01999724-7596-7707-8a20-fd53f31d5cb2',
  input: { result: 'awaiting_part', summary: 'Fan stopped', next_action: 'Order motor', owner_id: 'me', update_by: '2030-02-01' },
};
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({ id: 'job' }), useIsFocused: () => mockFocused, Stack: { Screen: () => null } }));
jest.mock('@/features/jobs/useJobScreen', () => ({ useJobScreen: () => ({
  view: { job: mockJob }, actions: { open: true }, query: { refetch: jest.fn() },
}) }));
jest.mock('@/auth/session', () => ({
  useSignedIn: () => ({ user: { id: 'me', role: 'tech' } }), useApi: () => ({ post: mockPost, get: mockGet }),
}));
jest.mock('@/ui/Feedback', () => ({ ...jest.requireActual('@/ui/Feedback'), useToast: () => jest.fn() }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ store: mockStore }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/features/capture/PhotoViewer', () => ({}));
jest.mock('@/ui/Sheet', () => ({ Sheet: () => null }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/reveal', () => ({ revealInForm: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => {
  const View = jest.requireActual('react-native').View;
  const transition = { duration: () => transition, reduceMotion: () => transition };
  return { createAnimatedComponent: (component: unknown) => component, View,
    FadeIn: transition, FadeOut: transition, LinearTransition: transition, ReduceMotion: { System: 'system' },
    useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}) };
});

async function openPlan(version: number, saved = false) {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  if (!saved) await savePlan(mockStore, 'me', 'job', draft);
  mockPost.mockReset();
  const pending = saved ? { ...draft.input, job_id: 'job', owner_name: 'Alex', owner_active: true } : null;
  mockGet.mockResolvedValue({ job: { ...mockJob, version }, pending, owners: [{ id: 'me', name: 'Alex' }] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}><FollowUp /></QueryClientProvider>);
  await screen.findByText(saved ? 'Current plan' : 'Your draft');
}

it('presents the saved update first, shows copy failure inline and opens editing only on request', async () => {
  await openPlan(5, true);
  expect(screen.queryByText('Save follow-up')).toBeNull();
  mockCopy.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await fireEvent.press(screen.getByText('Copy customer update'));
  await screen.findByText('Select the text to copy it.');
  await fireEvent.press(screen.getByText('Copy customer update'));
  await screen.findByText('Customer update copied');
  expect(screen.queryByText('Select the text to copy it.')).toBeNull();
  expect(mockCopy.mock.calls[1]?.[0]).toContain('Order motor');
  await fireEvent.press(screen.getByText('Edit follow-up'));
  expect(screen.getByDisplayValue('Order motor')).toBeTruthy();
  expect(mockPost).not.toHaveBeenCalled();
});

it('checks an open plan again on Copy and requires review of a changed promise', async () => {
  await openPlan(5, true);
  mockCopy.mockReset().mockResolvedValue(true);
  const pending = { ...draft.input, job_id: 'job', owner_name: 'Alex', owner_active: true, next_action: 'Confirm revised delivery' };
  mockGet.mockResolvedValue({ job: { ...mockJob, version: 6 }, pending, owners: [{ id: 'me', name: 'Alex' }] });
  await fireEvent.press(screen.getByText('Copy customer update'));
  expect(mockCopy).not.toHaveBeenCalled();
  await screen.findByText(/Confirm revised delivery/);
  expect(screen.getByText(/Nothing copied/)).toBeVisible();
  expect(screen.queryByText(/Order motor/)).toBeNull();
  await fireEvent.press(screen.getByText('Copy customer update'));
  await screen.findByText('Customer update copied');
  expect(mockCopy.mock.calls.map(args => args[0])).toEqual([expect.stringContaining('Confirm revised delivery')]);
  expect(screen.queryByText(/Nothing copied/)).toBeNull();
});

it.each([{ overdue: true }, { owner_active: false }])('withholds a promise if the same version becomes unavailable %j', async change => {
  await openPlan(5, true);
  mockCopy.mockReset().mockResolvedValue(true);
  const pending = { ...draft.input, job_id: 'job', owner_name: 'Alex', owner_active: true, ...change };
  mockGet.mockResolvedValue({ job: mockJob, pending, owners: [] });
  await fireEvent.press(screen.getByText('Copy customer update'));
  await screen.findByText(/Inactive owner|Update overdue/);
  expect(mockCopy).not.toHaveBeenCalled();
  expect(screen.queryByText(/We’ll update you by/)).toBeNull();
  expect(screen.queryByText('Copy customer update')).toBeNull();
});

it('does not suggest manual copying when the office can no longer confirm the plan', async () => {
  await openPlan(5, true);
  mockCopy.mockReset().mockResolvedValue(true);
  mockGet.mockRejectedValue(new Error('Network unavailable'));
  await fireEvent.press(screen.getByText('Copy customer update'));
  await screen.findByText('Refresh job and plan');
  expect(mockCopy).not.toHaveBeenCalled();
  expect(screen.queryByText(/Select the text|We’ll update you by/)).toBeNull();
});

it('cancels a pending copy if the technician starts an edit', async () => {
  await openPlan(5, true);
  mockCopy.mockReset().mockResolvedValue(true);
  let release!: (value: unknown) => void;
  const pending = { ...draft.input, job_id: 'job', owner_name: 'Alex', owner_active: true };
  mockGet.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  await fireEvent.press(screen.getByText('Copy customer update'));
  await fireEvent.press(screen.getByText('Edit follow-up'));
  await act(async () => { release({ job: mockJob, pending, owners: [{ id: 'me', name: 'Alex' }] }); });
  expect(screen.getByDisplayValue('Order motor')).toBeVisible();
  expect(mockCopy).not.toHaveBeenCalled();
});

it('retains changed-job drafts for comparison and requires confirmation before discard', async () => {
  await openPlan(6);
  expect(await screen.findByText('Order motor')).toBeTruthy();
  expect(screen.getByText('Owner · Alex')).toBeTruthy();
  expect(screen.getByText('Next update · 2030-02-01')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Waiting for approval' })).toBeNull();
  expect(screen.queryByText('Save follow-up')).toBeNull();
  await fireEvent.press(screen.getByText('Discard draft'));
  expect(await readPlan(mockStore, 'me', 'job')).toEqual(draft);
  await fireEvent.press(screen.getByText('Confirm discard'));
  await waitFor(async () => expect(await readPlan(mockStore, 'me', 'job')).toBeNull());
  expect(mockPost).not.toHaveBeenCalled();
});

it('compares an offline draft against an existing plan even at the same job version', async () => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  await savePlan(mockStore, 'me', 'job', draft);
  const pending = { ...draft.input, job_id: 'job', owner_name: 'Morgan', owner_id: 'lead', owner_active: true,
    summary: 'Office confirmed access', update_by: '2030-01-31' };
  mockGet.mockResolvedValue({ job: mockJob, pending, owners: [{ id: 'me', name: 'Alex' }, { id: 'lead', name: 'Morgan' }] });
  mockPost.mockReset();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const page = () => <QueryClientProvider client={client}><FollowUp /></QueryClientProvider>;
  mockOnline = false;
  try {
    const phone = await render(page());
    await screen.findByDisplayValue('Fan stopped');
    mockOnline = true;
    await phone.rerender(page());
    expect(await screen.findByText(/Office confirmed access/)).toBeTruthy();
    expect(screen.getByText('Waiting for a part · Morgan')).toBeTruthy();
    expect(screen.getByText('Fan stopped')).toBeTruthy();
    expect(screen.getByText('Owner · Alex')).toBeTruthy();
    expect(screen.getByText('Waiting for a part')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Waiting for approval' })).toBeNull();
    expect(screen.queryByText('Save follow-up')).toBeNull();
    await fireEvent.press(screen.getByText('Continue editing draft'));
    expect(screen.getByDisplayValue('Fan stopped')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save follow-up' })).toBeEnabled();
    expect(mockPost).not.toHaveBeenCalled();
    expect(await readPlan(mockStore, 'me', 'job')).toEqual(draft);
  } finally {
    mockOnline = true;
  }
});

it('does not nominate the technician as the owner of an unseen plan offline', async () => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  mockOnline = false;
  try {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    await render(<QueryClientProvider client={client}><FollowUp /></QueryClientProvider>);
    await fireEvent.press(await screen.findByText('Unable to verify'));
    await screen.findByText('Draft saved on this phone');
    expect((await readPlan(mockStore, 'me', 'job'))?.input.owner_id).toBe('');
  } finally {
    mockOnline = true;
  }
});

it('keeps an online draft editable while waiting for the owner and never sends it automatically', async () => {
  let release!: (value: unknown) => void;
  mockGet.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  await openPlan(5);
  expect(screen.queryByText('Check the owner when connected.')).toBeNull();
  expect(screen.getByText('Checking the office plan and owner…')).toBeTruthy();
  expect(screen.queryByText('Save follow-up')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Next action'), 'Confirm delivery');
  await waitFor(async () => expect((await readPlan(mockStore, 'me', 'job'))?.input.next_action).toBe('Confirm delivery'));
  await act(async () => { release({ job: mockJob, pending: null, owners: [{ id: 'me', name: 'Alex' }] }); });
  expect(await screen.findByRole('button', { name: 'Save follow-up' })).toBeEnabled();
  expect(screen.getByDisplayValue('Confirm delivery')).toBeTruthy();
  expect(mockPost).not.toHaveBeenCalled();
});

it('withholds the previous customer promise and editing until the office plan is checked', async () => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const pending = { ...draft.input, job_id: 'job', owner_name: 'Alex', owner_active: true };
  const plan = { job: mockJob, pending, owners: [{ id: 'me', name: 'Alex' }] };
  client.setQueryData(['follow-up', 'job', 'me'], plan);
  let release!: (value: unknown) => void;
  mockGet.mockReset().mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  await render(<QueryClientProvider client={client}><FollowUp /></QueryClientProvider>);
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  expect(screen.queryByText('Copy customer update')).toBeNull();
  expect(screen.queryByText('Edit follow-up')).toBeNull();
  expect(screen.queryByText(/Order motor/)).toBeNull();
  await act(async () => {
    release({ ...plan, job: { ...mockJob, version: 6 }, pending: { ...pending, next_action: 'Confirm delivery' } });
  });
  expect(await screen.findByText(/Confirm delivery/)).toBeTruthy();
  expect(screen.getByText('Copy customer update')).toBeTruthy();
});

it.each([{ id: 'elsewhere', version: 6 }, { version: 5 }, { asset_id: 'different', version: 6 }])(
  'retains the local plan if a save receipt cannot establish the change %j', async change => {
    await openPlan(5);
    mockPost.mockResolvedValueOnce({ ...mockJob, ...change });
    await fireEvent.press(await screen.findByRole('button', { name: 'Save follow-up' }));
    await screen.findByText(describeError(new ContractError('test', 'invalid')));
    expect(await readPlan(mockStore, 'me', 'job')).toEqual(draft);
  });

it.each(['job', 'pending'])('never displays a %s response for another order', async field => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  mockGet.mockResolvedValue({
    job: { ...mockJob, id: field === 'job' ? 'unexpected' : 'job' },
    pending: { ...draft.input, job_id: field === 'pending' ? 'unexpected' : 'job', owner_name: 'Alex', owner_active: true },
    owners: [{ id: 'me', name: 'Alex' }],
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}><FollowUp /></QueryClientProvider>);
  await screen.findByText(describeError(new ContractError('test', 'invalid')));
  expect(screen.queryByText('Copy customer update')).toBeNull();
  expect(screen.queryByText(/Order motor/)).toBeNull();
});

it('retries the same confirmed plan after a failed response, then removes its local draft', async () => {
  await openPlan(5);
  mockPost.mockRejectedValueOnce(new ApiError(503, null)).mockResolvedValueOnce({ ...mockJob, version: 6 });
  expect(mockPost).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByRole('button', { name: 'Save follow-up' }));
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  expect(await readPlan(mockStore, 'me', 'job')).toEqual(draft);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save follow-up' })).toBeEnabled());
  await fireEvent.press(screen.getByText('Save follow-up'));
  await waitFor(async () => expect(await readPlan(mockStore, 'me', 'job')).toBeNull());
  expect(mockPost.mock.calls[0]).toEqual(mockPost.mock.calls[1]);
  expect(mockPost.mock.calls[1][3]).toEqual({ ifMatch: 5, idempotencyKey: draft.key });
});

it.each([
  { today: '2030-01-31', overdue: true },
  { today: '2030-02-02', overdue: false },
  { today: '2030-02-02', overdue: undefined },
])('keeps the expired plan available for correction without offering a past promise ($today, $overdue)', async ({ today, overdue }) => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(today + 'T12:00:00Z'));
  try {
    mockStore = await prepare(nodeDatabase());
    await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
    mockPost.mockReset();
    const pending = { ...draft.input, job_id: 'job', owner_name: 'Alex', owner_active: true, overdue };
    mockGet.mockResolvedValue({ job: mockJob, pending, owners: [{ id: 'me', name: 'Alex' }] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const view = await render(<QueryClientProvider client={client}><FollowUpLink id="job" /></QueryClientProvider>);
    await screen.findByRole('button', { name: /Update overdue.*2030-02-01/ });
    await view.rerender(<QueryClientProvider client={client}><FollowUp /></QueryClientProvider>);
    await screen.findByText(/Update overdue/);
    expect(screen.getByText(/Order motor.*2030-02-01/)).toBeVisible();
    expect(screen.queryByText(/We’ll update you by/)).toBeNull();
    expect(screen.queryByText('Copy customer update')).toBeNull();
    await fireEvent.press(screen.getByText('Edit follow-up'));
    expect(screen.getByDisplayValue('Order motor')).toBeVisible();
    expect(screen.getByDisplayValue('2030-02-01')).toBeVisible();
    expect(screen.getByText('Choose today or a later date in company time.')).toBeVisible();
    await fireEvent.changeText(screen.getByLabelText('Next customer update by'), '20300203');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save follow-up' })).toBeEnabled());
    expect(mockPost).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

it('keeps impossible customer dates in a draft and accepts a real date entered on a number pad', async () => {
  await openPlan(5);
  await screen.findByRole('button', { name: 'Save follow-up' });
  const field = screen.getByLabelText('Next customer update by');
  const save = () => screen.getByRole('button', { name: 'Save follow-up' });
  await fireEvent.changeText(field, '2031-02-29');
  await screen.findByText('Enter a real date in YYYY-MM-DD format.');
  await waitFor(() => expect(screen.getByText('Draft saved on this phone')).toBeTruthy());
  expect(save()).toBeDisabled();
  expect((await readPlan(mockStore, 'me', 'job'))?.input.update_by).toBe('2031-02-29');
  await fireEvent.changeText(field, '20320229');
  await waitFor(() => expect(save()).toBeEnabled());
  expect(screen.getByDisplayValue('2032-02-29')).toBeTruthy();
  expect((await readPlan(mockStore, 'me', 'job'))?.input.update_by).toBe('2032-02-29');
  expect(mockPost).not.toHaveBeenCalled();
});

it('chooses today or tomorrow without publishing the saved visit plan', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2029-12-31T11:05:00Z'));
  try {
    await openPlan(5);
    await fireEvent.press(screen.getByRole('button', { name: 'Today' }));
    expect(screen.getByDisplayValue('2029-12-31')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Tomorrow' }));
    await waitFor(async () => expect((await readPlan(mockStore, 'me', 'job'))?.input.update_by).toBe('2030-01-01'));
    expect(mockPost).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

it('finds a saved follow-up on the job after an offline restart and refreshes when the technician returns', async () => {
  mockOnline = false;
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  await savePlan(mockStore, 'me', 'job', draft);
  mockGet.mockReset();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const link = () => <QueryClientProvider client={client}><FollowUpLink id="job" /></QueryClientProvider>;
  try {
    const view = await render(link());
    await screen.findByText(/Continue your draft/);
    expect(screen.queryByText(/Start a local draft/)).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
    mockFocused = false;
    await view.rerender(link());
    await deletePlan(mockStore, 'me', 'job', draft);
    await savePlan(mockStore, 'me', 'another-job', draft);
    mockFocused = true;
    await view.rerender(link());
    await screen.findByText(/Start a local draft/);
    expect(screen.queryByText(/Continue your draft/)).toBeNull();
  } finally {
    mockOnline = true;
    mockFocused = true;
  }
});

it('does not announce a cached follow-up deadline on the job until the office confirms it', async () => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const pending = { ...draft.input, job_id: 'job', owner_name: 'Alex', owner_active: true };
  client.setQueryData(['follow-up', 'job', 'me'], { job: mockJob, pending, owners: [] });
  let release!: (value: unknown) => void;
  mockGet.mockReset().mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  await render(<QueryClientProvider client={client}><FollowUpLink id="job" /></QueryClientProvider>);
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: /2030-02-01/ })).toBeNull();
  await screen.findByRole('button', { name: /Checking the office plan/ });
  await act(async () => {
    release({ job: mockJob, pending: { ...pending, update_by: '2030-02-06' }, owners: [] });
  });
  await screen.findByRole('button', { name: /Visit follow-up.*Alex.*2030-02-06/ });
});

it('announces the unsent edit separately from the current owner and next update', async () => {
  await openPlan(5, true);
  await savePlan(mockStore, 'me', 'job', draft);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}><FollowUpLink id="job" /></QueryClientProvider>);
  await screen.findByRole('button', { name: /Visit follow-up.*Continue your draft.*Waiting for a part.*Alex.*2030-02-01/i });
  expect(mockPost).not.toHaveBeenCalled();
});
