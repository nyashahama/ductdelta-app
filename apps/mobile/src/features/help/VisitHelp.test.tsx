import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ApiError } from '@/api/errors';
import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, type LocalStore } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import LeadInbox from '@/app/help';
import LeadReply from '@/app/help/[id]';
import VisitHelp from '@/app/session/[id]/help';

import { questionDraft, replyDraft } from './drafts';

let mockStore: LocalStore;
let mockCache: Cache;
let mockOnline = true;
const mockGet = jest.fn();
const mockPost = jest.fn();
const mockSession = '0190a6e4-0000-7000-8000-000000000002';
const mockTech = '0190a6e4-0000-7000-8000-000000000004';
const mockJob = '0190a6e4-0000-7000-8000-000000000006';
const lead = '0190a6e4-0000-7000-8000-000000000003';
const key = '0190a6e4-0000-7000-8000-000000000005';
let mockUser = { id: mockTech, role: 'tech' };
let mockId = mockSession;
const draft = { id: key, recipient: lead, text: 'Which family?' };
const sent = {
  id: key, session_id: mockSession, job_id: mockJob,
  recipient_id: lead, recipient_name: 'Morgan', recipient_active: true, status: 'sent',
  requested_by: mockTech, requester_name: 'Alex', question: draft.text,
  requested_at: '2026-12-15T10:19:00Z', reference: 'OPS-42', site: 'School', equipment: 'AR-48', serial: '7345',
};
const state = { active: true, recipients: [{ id: lead, name: 'Morgan', role: 'lead' }], requests: [] };

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: mockId }), Stack: { Screen: () => null },
  useIsFocused: () => true, useNavigation: () => ({ addListener: () => jest.fn() }), usePreventRemove: () => jest.fn(),
}));
jest.mock('@/features/session/useSessionLive', () => ({ useSessionQuery: () => ({
  data: { id: mockSession, job_id: mockJob },
}) }));
jest.mock('@/features/jobs/queries', () => ({ useJob: () => ({
  data: { id: mockJob, session: { id: mockSession }, external_ref: 'OPS-42', asset: { site_name: 'School', serial: '7345' } },
}) }));
jest.mock('@/api/ids', () => ({ uuidv7: () => '0190a6e4-0000-7000-8000-000000000005' }));
jest.mock('@/auth/session', () => ({
  useSignedIn: () => ({ user: mockUser, tenant: { unit_system: 'metric' } }), useApi: () => ({ post: mockPost, get: mockGet }),
}));
jest.mock('@/ui/Feedback', () => ({ ...jest.requireActual('@/ui/Feedback'), useToast: () => jest.fn() }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ store: mockStore, cache: mockCache }) }));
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

const read = () => questionDraft.read(mockStore, mockTech, mockSession);
beforeEach(async () => {
  mockId = mockSession;
  mockUser = { id: mockTech, role: 'tech' };
  mockStore = await prepare(nodeDatabase());
  mockCache = new Cache(mockStore, mockTech);
  await mockCache.putMeta(cacheOwnerKey, mockTech);
  await mockCache.put('cached_sessions', mockSession, { id: mockSession, job_id: mockJob });
  mockPost.mockReset();
  mockGet.mockReset().mockResolvedValue(state);
  mockOnline = true;
});

function open(view = <VisitHelp />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(<QueryClientProvider client={client}>{view}</QueryClientProvider>);
}

it('saves offline, asks for a recipient after restart and never sends on reconnect', async () => {
  mockOnline = false;
  const view = await open();
  await fireEvent.changeText(await screen.findByLabelText('Your question'), draft.text);
  expect(screen.getByText(/OPS-42/)).toBeTruthy();
  expect(screen.getByText(/7345/)).toBeTruthy();
  await waitFor(async () => expect(await read()).toEqual({ ...draft, recipient: '' }));
  await view.unmount();
  expect(mockGet).not.toHaveBeenCalled();
  mockOnline = true;
  await open();
  expect(await screen.findByDisplayValue(draft.text)).toBeTruthy();
  await fireEvent.press(await screen.findByRole('button', { name: 'Morgan · Lead' }));
  await waitFor(async () => expect(await read()).toEqual(draft));
  expect(mockPost).not.toHaveBeenCalled();
  expect(screen.getByText('Send to Morgan')).toBeTruthy();
});

const answered = { ...sent, status: 'answered', reply: 'Check the revision.', answered_at: '2026-12-15T10:25:00Z' };

async function saveReply() {
  mockGet.mockResolvedValue({ ...state, requests: [answered] });
  const view = await open();
  expect(await screen.findByText(answered.reply)).toBeTruthy();
  await view.unmount();
}

it('keeps confirmed answers after an offline restart without the directory or stale actions', async () => {
  await saveReply();
  const copy = await mockCache.getDoc(`replies:${mockSession}`);
  expect(copy).toMatchObject({ job_id: mockJob, replies: [{ question: draft.text, reply: answered.reply }] });
  expect(JSON.stringify(copy)).not.toMatch(/recipients|recipient_active|serial|equipment|site|status/);
  mockOnline = false;
  const offline = await open();
  expect(await screen.findByText(answered.reply)).toBeTruthy();
  expect(screen.getByText(/Saved replies · .*UTC/)).toBeTruthy();
  expect(screen.getByText('Which family?')).toBeTruthy();
  expect(screen.queryByText('Send to Morgan')).toBeNull();
  expect(screen.queryByText('Morgan · Lead')).toBeNull();
  expect(screen.getByLabelText('Your question')).toBeTruthy();
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(mockPost).not.toHaveBeenCalled();
  await offline.unmount();
  mockUser = { id: lead, role: 'tech' };
  await open();
  expect(await screen.findByLabelText('Your question')).toBeTruthy();
  expect(screen.queryByText(answered.reply)).toBeNull();
});

it.each(['job', 'session', 'request'] as const)('removes saved answers after a %s refusal', async kind => {
  await saveReply();
  if (kind === 'request') {
    mockGet.mockRejectedValue(new ApiError(403, null));
    const denied = await open();
    expect(await screen.findByText('Could not check requests')).toBeTruthy();
    await denied.unmount();
  } else {
    await mockCache.forgetVisit([kind, kind === 'job' ? mockJob : mockSession], Date.now());
  }
  mockOnline = false;
  await open();
  expect(await screen.findByLabelText('Your question')).toBeTruthy();
  expect(screen.queryByText(answered.reply)).toBeNull();
  expect(await mockCache.getDoc(`replies:${mockSession}`)).toBeNull();
});

it('keeps the same request ID through an outage and only clears a confirmed question', async () => {
  await questionDraft.save(mockStore, mockTech, mockSession, draft);
  mockPost.mockRejectedValueOnce(new ApiError(503, null)).mockImplementationOnce(() => {
    mockGet.mockResolvedValue({ ...state, requests: [sent] });
    return sent;
  });
  await open();
  await fireEvent.press(await screen.findByText('Send to Morgan'));
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  expect(await read()).toEqual(draft);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send to Morgan' })).toBeEnabled());
  await fireEvent.press(screen.getByText('Send to Morgan'));
  expect(await screen.findByText('Sent to Morgan')).toBeTruthy();
  expect(mockPost.mock.calls.map(([path, body]) => [path, body])).toEqual(Array(2).fill([
    `/v1/sessions/${mockSession}/help`, { id: key, recipient_id: lead, question: draft.text },
  ]));
  await waitFor(async () => expect(await read()).toBeNull());
});

it('reconciles a lost receipt on reopening and makes cancellation a separate decision', async () => {
  await questionDraft.save(mockStore, mockTech, mockSession, draft);
  mockGet.mockResolvedValue({ ...state, requests: [sent] });
  let allowRemoval!: () => void;
  const delayed = new Promise<void>(resolve => { allowRemoval = resolve; });
  const remove = questionDraft.remove;
  const cleanup = jest.spyOn(questionDraft, 'remove').mockImplementationOnce(async (...args) => {
    await delayed;
    return remove(...args);
  });
  await open();
  await screen.findByText('Sent to Morgan');
  await waitFor(() => expect(cleanup).toHaveBeenCalled());
  expect(screen.queryByText('Send to Morgan')).toBeNull();
  await act(async () => { allowRemoval(); await cleanup.mock.results[0]?.value; });
  cleanup.mockRestore();
  expect(screen.getByText('15 Dec 2026, 10:19 UTC')).toBeVisible();
  await waitFor(async () => expect(await read()).toBeNull());
  expect(screen.queryByText('Send to Morgan')).toBeNull();
  await fireEvent.press(screen.getByText('Cancel request'));
  expect(mockPost).not.toHaveBeenCalled();
  const cancelled = { ...sent, status: 'cancelled', cancelled_at: sent.requested_at };
  mockPost.mockImplementation(() => {
    mockGet.mockResolvedValue({ ...state, requests: [cancelled] });
    return cancelled;
  });
  await fireEvent.press(screen.getByText('Confirm cancellation'));
  await screen.findByText('Request cancelled');
  expect(mockPost.mock.calls[0]?.[0]).toBe(`/v1/sessions/${mockSession}/help/${key}/cancel`);
});

it('keeps unsent text available when the visit closes or the lead becomes unavailable', async () => {
  await questionDraft.save(mockStore, mockTech, mockSession, draft);
  mockGet.mockResolvedValue({ ...state, active: false, recipients: [] });
  await open();
  expect(await screen.findByText(draft.text)).toBeTruthy();
  expect(screen.queryByText('Send to Morgan')).toBeNull();
  expect(mockPost).not.toHaveBeenCalled();
  expect(await read()).toEqual(draft);
});

it('blocks a technician deep link to an inbox or someone else’s reply before reading data', async () => {
  const visit = await open(<LeadInbox />);
  expect(screen.getByText('Lead access required')).toBeTruthy();
  await visit.unmount();
  await open(<LeadReply />);
  expect(screen.getByText('Lead access required')).toBeTruthy();
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

async function asLead() {
  mockUser = { id: lead, role: 'lead' };
  mockId = key;
  await new Cache(mockStore, lead).putMeta(cacheOwnerKey, lead);
}

it('pages only the signed-in lead’s open requests and offers a way back from an empty page', async () => {
  await asLead();
  mockGet.mockResolvedValueOnce({ items: [sent], more: true }).mockResolvedValue({ items: [], more: false });
  await open(<LeadInbox />);
  await screen.findByText(/OPS-42/);
  await fireEvent.press(screen.getByText('Next requests'));
  await screen.findByText('Previous requests');
  expect(mockGet.mock.calls[1]?.[0]).toBe('/v1/help?offset=50');
  expect(mockPost).not.toHaveBeenCalled();
});

it('acknowledges separately, persists an unsent reply and removes it only on the matching receipt', async () => {
  await asLead();
  let current = sent;
  mockGet.mockImplementation(async (path: string) => path.startsWith('/v1/sessions/')
    ? { id: mockSession, job_id: sent.job_id, status: 'active', events: [] } : current);
  const reply = 'Please send the model.';
  mockPost.mockImplementation(async (_path, body) => {
    current = body.action === 'acknowledge'
      ? { ...current, status: 'acknowledged', acknowledged_at: sent.requested_at } as typeof current
      : { ...current, status: 'answered', reply, answered_at: sent.requested_at } as typeof current;
    return current;
  });
  await open(<LeadReply />);
  expect(await screen.findByText(draft.text)).toBeTruthy();
  expect(mockPost).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Acknowledge'));
  await screen.findByText('Acknowledged');
  expect(mockPost.mock.calls[0]?.[1]).toEqual({ action: 'acknowledge' });
  await fireEvent.changeText(await screen.findByLabelText('Your reply'), reply);
  await screen.findByText('Draft saved on this phone');
  expect((await replyDraft.read(mockStore, lead, key))?.text).toBe(reply);
  await fireEvent.press(screen.getByText('Send reply'));
  await screen.findByText('Reply sent');
  expect(mockPost.mock.calls[1]?.[1]).toEqual({ action: 'reply', reply });
  await waitFor(async () => expect(await replyDraft.read(mockStore, lead, key)).toBeNull());
});
