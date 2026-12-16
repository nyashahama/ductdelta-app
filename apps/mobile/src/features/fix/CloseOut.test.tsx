import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { ApiError } from '@/api/errors';
import { Cache } from '@/offline/cache';
import { cacheOwnerKey, prepare, type LocalStore } from '@/offline/database';
import { nodeDatabase } from '@/offline/nodeDatabase.testutil';

import { CloseOut } from './CloseOut';
import { RepairDetails } from './RepairDetails';
import { emptyFix, type FixForm } from './fixForm';
import { readRepairDraft, writeRepairDraft } from './repairDraftStore';

let mockStore: LocalStore;
const mockRequest = jest.fn(() => new Promise<never>(() => {}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  router: { push: (value: unknown) => mockPush(value) },
  ...jest.requireActual('../draftNavigation.testutil').routerHooks, Stack: { Screen: () => null },
}));
jest.mock('@/auth/session', () => ({
  useSignedIn: () => ({ user: { id: 'me', role: 'tech' } }), useApi: () => ({ request: mockRequest }),
}));
jest.mock('@/ui/Feedback', () => ({ ...jest.requireActual('@/ui/Feedback'), useToast: () => jest.fn() }));
jest.mock('@/offline/DataProvider', () => ({ useData: () => ({ store: mockStore }) }));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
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

const job = { kind: 'job', id: 'job', assetId: 'unit', proposal: null, evidence: null } as const;
async function openRepair(initial: Partial<FixForm> = {}, suggestedParts?: { part_number: string; description: string }[]) {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  const submit = jest.fn(() => new Promise<never>(() => {}));
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <CloseOut context={job} suggestedParts={suggestedParts} initial={{ ...emptyFix('R-410A'), root_cause: 'Loose mount', action: 'Checked', verification: 'Ran quietly', ...initial }}
        symptom="optional" unitName="Outdoor unit" defaultSymptom="Noise" accepted={false} submitLabel="Close job" onSubmit={submit} />
    </QueryClientProvider>,
  );
  await screen.findByTestId('fix-action');
  return submit;
}

it('preserves legacy suggested work but requires a deliberate review before closing', async () => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  const context = { ...job, kind: 'session' as const, proposal: 4 };
  await writeRepairDraft(mockStore, 'me', context, {
    form: { ...emptyFix(), root_cause: 'Loose mount', action: 'Replace mount' }, after: null,
  });
  const submit = jest.fn(() => new Promise<never>(() => {}));
  await render(<QueryClientProvider client={new QueryClient()}>
    <CloseOut context={context} initial={emptyFix()} symptom="hidden" unitName="Fan" defaultSymptom="Noise"
      accepted submitLabel="Close" onSubmit={submit} />
  </QueryClientProvider>);
  expect(await screen.findByTestId('fix-action')).toHaveDisplayValue('Replace mount');
  expect(screen.queryByTestId('submit-fix')).toBeNull();
  await fireEvent.changeText(screen.getByTestId('fix-action'), 'Secured mount');
  await fireEvent.press(screen.getByTestId('confirm-work'));
  await fireEvent.press(screen.getByRole('radio', { name: 'Repaired and checked' }));
  await fireEvent.changeText(screen.getByTestId('fix-verification'), 'Ran quietly');
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ action: 'Secured mount' }));
});

it('keeps the draft and opens the assigned job for follow-up without closing its session', async () => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  const context = { ...job, id: 'session-8', kind: 'session' as const };
  const submit = jest.fn();
  await render(<QueryClientProvider client={new QueryClient()}>
    <CloseOut context={context} followUpJobId="job-7" initial={emptyFix()} symptom="hidden" unitName="Unit" defaultSymptom="Noise"
      accepted={false} submitLabel="Close" onSubmit={submit} />
  </QueryClientProvider>);
  await fireEvent.changeText(await screen.findByTestId('fix-action'), 'Secured panel');
  await fireEvent.press(screen.getByRole('radio', { name: 'Unable to verify' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Plan a follow-up', disabled: false }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/job/[id]/follow-up', params: { id: 'job-7' } });
  expect(submit).not.toHaveBeenCalled();
  expect((await readRepairDraft(mockStore, 'me', context))?.form.action).toBe('Secured panel');
});

it('requires a technician verification or reason and an explicit quantity', async () => {
  const submit = await openRepair({ verification: '' }, [{ part_number: 'CP9', description: 'Clip' }]);
  const save = screen.getByTestId('submit-fix');
  await fireEvent.press(save);
  expect(submit).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByTestId('fix-verification'), 'Power unavailable');
  await fireEvent.press(screen.getByRole('radio', { name: 'Unable to verify' }));
  expect(screen.queryByRole('button', { name: 'Plan a follow-up' })).toBeNull();
  await fireEvent.press(screen.getByText('Parts'));
  expect(screen.queryByLabelText('Part number')).toBeNull();
  await fireEvent.press(screen.getByText('I used CP9'));
  expect(screen.getByLabelText('Qty')).toHaveDisplayValue('');
  await fireEvent.press(save);
  expect(submit).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Qty'), '3');
  await fireEvent.press(save);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    notes: 'Verification: Power unavailable', service_result: 'unverified', parts_used: [{ part_number: 'CP9', quantity: 3, description: 'Clip' }],
  }));
});

it('submits the last work entered even if Save is in the same batch', async () => {
  const submit = await openRepair({ service_result: 'restored' });
  await act(async () => {
    await fireEvent.changeText(screen.getByTestId('fix-action'), 'Secured mount');
    await fireEvent.press(screen.getByTestId('submit-fix'));
  });
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ action: 'Secured mount' }));
});

it('preserves adjacent field edits and the part number when the quantity changes immediately', async () => {
  await openRepair();
  await fireEvent.press(screen.getByText('Parts'));
  await fireEvent.press(screen.getByTestId('add-part'));
  await act(async () => {
    await fireEvent.changeText(screen.getByTestId('fix-action'), 'Replaced clips');
    await fireEvent.changeText(screen.getByLabelText('Part number'), 'CP9');
    await fireEvent.changeText(screen.getByLabelText('Qty'), '3');
  });
  expect(screen.getByLabelText('Part number')).toHaveDisplayValue('CP9');
  expect(await readRepairDraft(mockStore, 'me', job)).toMatchObject({
    form: { action: 'Replaced clips', parts: [{ part_number: 'CP9', quantity: '3' }] },
  });
});

it('identifies each part and refrigerant entry by row and keeps the selected values when another row is removed', async () => {
  await openRepair();
  await fireEvent.press(screen.getByText('Parts'));
  await fireEvent.press(screen.getByTestId('add-part'));
  await fireEvent.press(screen.getByTestId('add-part'));
  await fireEvent.changeText(screen.getByLabelText('Part number, part 1'), 'FL-010');
  await fireEvent.changeText(screen.getByLabelText('Part number, part 2'), 'FL-045');
  await fireEvent.changeText(screen.getByLabelText('Qty, part 2'), '2');
  await fireEvent.changeText(screen.getByLabelText('Description, part 2'), 'Air filter');
  await fireEvent.press(screen.getByLabelText('Remove part 1'));
  expect(screen.getByLabelText('Part number')).toHaveDisplayValue('FL-045');
  expect(screen.getByLabelText('Qty')).toHaveDisplayValue('2');
  expect(screen.getByLabelText('Description')).toHaveDisplayValue('Air filter');

  await fireEvent.press(screen.getByText('Refrigerant'));
  await fireEvent.press(screen.getByText('Add refrigerant'));
  await fireEvent.press(screen.getByText('Add refrigerant'));
  await fireEvent.changeText(screen.getByLabelText('Type, refrigerant 2'), 'R-123');
  await fireEvent.changeText(screen.getByLabelText('Recovered (lb), refrigerant 2'), '3.40');
  await fireEvent.changeText(screen.getByLabelText('Charged (lb), refrigerant 2'), '1.25');
  expect(screen.getByLabelText('Recovered (lb), refrigerant 1')).toHaveDisplayValue('0');
  await fireEvent.press(screen.getByLabelText('Remove refrigerant 1'));
  expect(screen.getByLabelText('Type')).toHaveDisplayValue('R-123');
  expect(screen.getByLabelText('Recovered (lb)')).toHaveDisplayValue('3.40');
  expect(screen.getByLabelText('Charged (lb)')).toHaveDisplayValue('1.25');
});

it('validates the last two weights together before sending the report', async () => {
  const submit = await openRepair({ service_result: 'restored' });
  await fireEvent.press(screen.getByText('Refrigerant'));
  await fireEvent.press(screen.getByText('Add refrigerant'));
  const save = screen.getByTestId('submit-fix');
  await act(async () => {
    await fireEvent.changeText(screen.getByLabelText('Recovered (lb)'), '1,25');
    await fireEvent.changeText(screen.getByLabelText('Charged (lb)'), '-2');
    await fireEvent.press(save);
  });
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText('Use at least 0.')).toBeVisible();
  await act(async () => {
    await fireEvent.changeText(screen.getByLabelText('Charged (lb)'), '2');
    await fireEvent.press(save);
  });
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    refrigerant: [{ refrigerant: 'R-410A', recovered_lb: 1.25, charged_lb: 2 }],
  }));
});

it('removes just the selected occurrence of a repeated code from a suggested report', async () => {
  await openRepair({ fault_codes: ['E7', 'E8', 'E7'] });
  await fireEvent.press(screen.getByText('Fault codes'));
  await fireEvent.press(screen.getAllByRole('button', { name: 'Remove fault code E7' })[1]!);
  expect(await readRepairDraft(mockStore, 'me', job)).toMatchObject({ form: { fault_codes: ['E7', 'E8'] } });
});

async function openSavedReport() {
  mockRequest.mockClear();
  const fix = {
    id: 'record', job_id: 'job', asset_id: 'unit', symptom: 'Noise', root_cause: 'Loose mount', action: 'Checked',
    parts_used: [], refrigerant: [], confirmed_by: 'me', version: 2, fsm_summary: 'Report', outcome: 'pending' as const,
    confirmed_at: new Date().toISOString(), editable_until: new Date(Date.now() + 3600_000).toISOString(),
  };
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <RepairDetails fix={fix} unit="Outdoor unit" unitRefrigerant={null} onDismiss={jest.fn()} />
    </QueryClientProvider>,
  );
  return screen.getByTestId('fix-action');
}

it('keeps the edits but waits for a new tap after a refused report save', async () => {
  jest.useFakeTimers();
  try {
    mockRequest.mockRejectedValueOnce(new ApiError(429, { code: 'rate_limited' }, 4));
    const action = await openSavedReport();
    await fireEvent.changeText(action, 'Cleaned both filters');
    const save = screen.getByTestId('save-report');
    await fireEvent.press(save);
    expect(screen.getByRole('button', { name: 'Try again in 4s' })).toBeDisabled();
    await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
    expect(screen.getByRole('button', { name: 'Try again in 1s' })).toBeDisabled();
    await fireEvent.press(save);
    expect(action).toHaveDisplayValue('Cleaned both filters');
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockRequest.mock.calls[1]).toEqual(mockRequest.mock.calls[0]);
  } finally {
    jest.useRealTimers();
  }
});

it('sends the last edit and uses the open report version when updating a completed repair', async () => {
  const action = await openSavedReport();
  await fireEvent.changeText(action, 'Secured');
  await act(async () => {
    await fireEvent.changeText(action, 'Secured and retested');
    await fireEvent.press(screen.getByTestId('save-report'));
  });
  expect(mockRequest).toHaveBeenCalledWith('PATCH', '/v1/fix-records/record', expect.objectContaining({
    ifMatch: 2, body: expect.objectContaining({ action: 'Secured and retested' }),
  }));
});

it('explains which field can reach the customer and restores that hint after correcting an error', async () => {
  const submit = await openRepair({ action: '', service_result: 'restored' });
  const work = screen.getByTestId('fix-action');
  const notes = screen.getByLabelText('Service notes');
  expect(work).toHaveProp('accessibilityHint', expect.stringMatching(/customer update/i));
  expect(notes).toHaveProp('accessibilityHint', expect.stringMatching(/team only/i));
  await fireEvent.changeText(notes, 'Review with lead');
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).not.toHaveBeenCalled();
  expect(work.props.accessibilityHint).not.toMatch(/customer update/i);
  await fireEvent.changeText(work, 'Secured cover');
  expect(work).toHaveProp('accessibilityHint', expect.stringMatching(/customer update/i));
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    action: 'Secured cover', notes: 'Verification: Ran quietly\nReview with lead',
  }));
});

it('stops a contradictory older report before queueing it for sync', async () => {
  const submit = await openRepair({ service_result: 'restored', verification: 'Site locked.\nNo test possible.' });
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText('Enter the test result that confirmed service was working.')).toBeVisible();
});

it('keeps reasons separate from test results across changes of mind', async () => {
  const submit = await openRepair({ service_result: 'unverified', verification: 'Site locked. No test possible.' });
  const check = () => screen.getByTestId('fix-verification');
  const select = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
  await select('Repaired and checked');
  expect(check()).toHaveDisplayValue('');
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText('Enter the test result that confirmed service was working.')).toBeVisible();
  await fireEvent.changeText(check(), 'No vibration on restart');
  await select('Unable to verify');
  expect(check()).toHaveDisplayValue('Site locked. No test possible.');
  await select('Repaired and checked');
  expect(check()).toHaveDisplayValue('No vibration on restart');
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    service_result: 'restored', notes: 'Verification: No vibration on restart',
  }));
});

it('does not infer restored service from a free text check, and records the explicit choice', async () => {
  const submit = await openRepair({ service_result: undefined });
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText('Choose the service result for this visit.')).toBeVisible();
  await fireEvent.press(screen.getByRole('radio', { name: 'Repaired and checked' }));
  await fireEvent.press(screen.getByTestId('submit-fix'));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ service_result: 'restored', notes: 'Verification: Ran quietly' }));
});

it.each([true, false])('keeps technician notes but hides stopped suggestions in an old draft (work reviewed %s)', async reviewed => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  const context = { ...job, kind: 'session' as const, proposal: 4 };
  const form = {
    ...emptyFix(), root_cause: 'Disputed cause', action: 'Work in old draft', notes: 'My site note',
    parts: [{ key: '1', part_number: 'MT-44', description: 'Mount', quantity: '1' }],
    ...(reviewed ? { workReviewed: true } : {}),
  };
  await writeRepairDraft(mockStore, 'me', context, { form, after: null });
  const submit = jest.fn();
  await render(<QueryClientProvider client={new QueryClient()}>
    <CloseOut context={{ ...context, proposal: null, technicianStopped: true }} initial={emptyFix()} symptom="hidden"
      unitName="Fan" defaultSymptom="Noise" accepted={false} submitLabel="Close" onSubmit={submit} />
  </QueryClientProvider>);
  expect(await screen.findByText('My site note')).toBeVisible();
  expect(screen.queryByText('Disputed cause')).toBeNull();
  expect(!!screen.queryByText('Work in old draft')).toBe(reviewed);
  expect(!!screen.queryByText(/MT-44/)).toBe(reviewed);
  expect(screen.queryByTestId('submit-fix')).toBeNull();
  expect((await readRepairDraft(mockStore, 'me', context))?.form.root_cause).toBe('Disputed cause');
  expect(submit).not.toHaveBeenCalled();
});

it('lets a technician plan a follow-up immediately after a safety stop without closing the job', async () => {
  mockStore = await prepare(nodeDatabase());
  await new Cache(mockStore, 'me').putMeta(cacheOwnerKey, 'me');
  const context = { ...job, id: 'session-8', kind: 'session' as const, technicianStopped: true, evidence: 'same reading' };
  const prior = { ...context, technicianStopped: false };
  await writeRepairDraft(mockStore, 'me', prior, { form: { ...emptyFix(), notes: 'Recorded on site' }, after: 70 });
  const submit = jest.fn();
  await render(<QueryClientProvider client={new QueryClient()}>
    <CloseOut context={context} followUpJobId="job-7" initial={emptyFix()} symptom="hidden" unitName="Unit" defaultSymptom="Noise"
      evidence={{ card: { seq: 2, step_number: 1, for_seq: 1, kind: 'test', title: 'Check pressure', instruction: 'Read gauge',
        unverified_claims: false, safety_added_by_server: false, safety: [], citations: [], hypotheses: [] },
        quantity: { value: 165, unit: 'Pa' } }}
      accepted={false} submitLabel="Close" onSubmit={submit} />
  </QueryClientProvider>);
  await screen.findByTestId('fix-action');
  expect(screen.queryByTestId('recheck')).toBeNull();
  expect(screen.getByText(/saved follow-up reading is excluded/)).toBeVisible();
  expect(screen.queryAllByText(/add a (new )?follow-up reading/i)).toHaveLength(0);
  expect((await readRepairDraft(mockStore, 'me', prior))?.after).toBe(70);
  expect(screen.queryAllByPlaceholderText(/capacitor/i)).toHaveLength(0);
  await fireEvent.press(screen.getByRole('button', { name: 'Plan a follow-up', disabled: false }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/job/[id]/follow-up', params: { id: 'job-7' } });
  expect(submit).not.toHaveBeenCalled();
});
