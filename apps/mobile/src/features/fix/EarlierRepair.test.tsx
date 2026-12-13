import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import type { JobDetail } from '@/api/schemas';
import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, type LocalStore } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { RepairDraftGate } from './RepairDraft';
import { EarlierRepair } from './EarlierRepair';
import { emptyFix } from './fixForm';
import { readRepairDraft, writeRepairDraft } from './repairDraftStore';

let mockStore: LocalStore;
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null }, router: { replace: (to: unknown) => mockReplace(to) },
}));
jest.mock('@/auth/session', () => ({ useSignedIn: () => ({ user: { id: 'tech', role: 'tech' } }) }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ store: mockStore }) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  FadeIn: { duration: () => null },
  View: jest.requireActual('react-native').View, createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }), useReducedMotion: () => true, useAnimatedStyle: () => ({}),
}));

const job: JobDetail = {
  id: 'job', assigned_to: 'tech', status: 'in_progress', asset_id: 'unit', version: 2, opened_at: '2026-12-12T08:30:00Z',
  asset: { id: 'unit', site_id: 'site', serial: '00061', manufacturer_text: 'Example', model_text: 'F12', has_manuals: false, version: 1 },
  session: { id: 'visit', job_id: 'job', status: 'active', created_at: '2026-12-12T09:00:00Z' },
};
const before = { kind: 'job' as const, id: 'job', assetId: 'unit', proposal: null, evidence: null };
const after = { ...before, kind: 'session' as const, id: 'visit' };
const draft = { form: { ...emptyFix(null), symptom: 'Intermittent cooling', notes: 'Check the return grille' }, after: null };

beforeEach(async () => {
  mockReplace.mockClear();
  mockStore = await prepare(nodeDatabase());
  const cache = new Cache(mockStore, 'tech');
  await cache.putMeta(cacheOwnerKey, 'tech');
  await cache.put('cached_jobs', job.id, job);
  await cache.put('cached_sessions', 'visit', job.session);
  await writeRepairDraft(mockStore, 'tech', before, draft);
});

async function review(record: JobDetail = job) {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <EarlierRepair job={record} jobId="job" visitId="visit" />
    </QueryClientProvider>,
  );
}

it('reloads the draft when a report reopens before the previous query is collected', async () => {
  const client = new QueryClient();
  client.setQueryData(['repair-draft', 'tech', before], await readRepairDraft(mockStore, 'tech', before));
  await writeRepairDraft(mockStore, 'tech', before, { ...draft, form: { ...draft.form, notes: 'Latest on phone' } });
  const view = await render(
    <QueryClientProvider client={client}>
      <RepairDraftGate context={before}>
        {saved => <Text>{saved?.form.notes}</Text>}
      </RepairDraftGate>
    </QueryClientProvider>,
  );
  expect(screen.queryByText(draft.form.notes)).toBeNull();
  expect(await screen.findByText('Latest on phone')).toBeVisible();
  await view.unmount();
  client.clear();
});

it('does not discard a later edit from a stale invitation to start a new report', async () => {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <RepairDraftGate context={{ ...before, assetId: 'changed' }}>
        {() => <Text>Fresh report</Text>}
      </RepairDraftGate>
    </QueryClientProvider>,
  );
  await fireEvent.press(await screen.findByText('Start a new report'));
  const discard = await screen.findByText('Discard draft');
  const edited = { ...draft, form: { ...draft.form, notes: 'Added after review' } };
  await writeRepairDraft(mockStore, 'tech', before, edited);
  await fireEvent.press(discard);
  expect((await readRepairDraft(mockStore, 'tech', before))?.form).toEqual(edited.form);
  expect(await screen.findByText(edited.form.notes)).toBeVisible();
  expect(screen.getByText(/draft changed/i)).toBeVisible();
  expect(screen.queryByText('Fresh report')).toBeNull();
  await fireEvent.press(screen.getByText('Start a new report'));
  await fireEvent.press(await screen.findByText('Discard draft'));
  expect(await screen.findByText('Fresh report')).toBeVisible();
  expect(await readRepairDraft(mockStore, 'tech', before)).toBeNull();
});

it('shows the unit and earlier notes before moving the saved work to the manual report', async () => {
  await review();
  expect(await screen.findByText('S/N 00061')).toBeVisible();
  expect(screen.getByText(draft.form.notes)).toBeVisible();
  expect(await readRepairDraft(mockStore, 'tech', after)).toBeNull();
  await fireEvent.press(screen.getByText('Use earlier draft'));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({
    pathname: '/session/[id]/close', params: { id: 'visit', manual: '1' },
  }));
  expect((await readRepairDraft(mockStore, 'tech', after))?.form).toEqual(draft.form);
});

it('keeps earlier notes readable but separate from a diagnosis after reopening the job', async () => {
  await review({ ...job, fix_record_id: 'confirmed', fix_record_ids: ['confirmed'] });
  expect(await screen.findByText(draft.form.notes)).toBeVisible();
  expect(screen.queryByText('Use earlier draft')).toBeNull();
  expect(screen.getByText('This job was reopened')).toBeVisible();
  expect(await readRepairDraft(mockStore, 'tech', after)).toBeNull();
});

it('retains both reports if another edit was saved while reviewing', async () => {
  await review();
  const button = await screen.findByText('Use earlier draft');
  await writeRepairDraft(mockStore, 'tech', after, { ...draft, form: { ...draft.form, notes: 'Newer' } });
  await fireEvent.press(button);
  const current = await screen.findByText('Open current report');
  expect(mockReplace).not.toHaveBeenCalled();
  expect(screen.queryByText('Use earlier draft')).toBeNull();
  await fireEvent.press(current);
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect((await readRepairDraft(mockStore, 'tech', after))?.form.notes).toBe('Newer');
  expect((await readRepairDraft(mockStore, 'tech', before))?.form.notes).toBe(draft.form.notes);
});

it.each([{ ...job, assigned_to: 'other' }, { ...job, asset: { ...job.asset!, id: 'other' } }])(
  'does not expose notes under a mismatched visit or unit',
  async record => {
    await review(record);
    expect(await screen.findByText('Earlier draft unavailable')).toBeVisible();
    expect(screen.queryByText(draft.form.notes)).toBeNull();
  },
);
