import { router } from 'expo-router';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { ApiError } from '@/api/errors';
import type { JobDetail } from '@/api/schemas';

import { EarlierReports } from './EarlierReports';
import { ReportVisitLogs } from './ReportVisitLogs';

const mockJob = jest.fn();
const mockOnline = jest.fn();
const mockSaved = jest.fn();
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/auth/session', () => ({}));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline() }));
jest.mock('@/features/jobs/queries', () => ({
  useJob: (id?: string) => mockJob(id),
  useSavedUnitLinks: (unit: string, enabled: boolean) => mockSaved(unit, enabled),
}));
jest.mock('@/features/session/useSessionLive', () => ({ useSessionQuery: jest.fn() }));
jest.mock('@/features/capture/PhotoViewer', () => ({}));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

const report = {
  id: 'report', job_id: 'job', asset_id: 'unit', confirmed_at: '2026-12-10T14:00:00Z', confirmed_by: 'alex',
};
const first = { id: 'early', job_id: 'job', ended_at: '2026-12-10T13:20:00Z', reason: 'escalated' } as const;
const job: JobDetail = {
  id: 'job', asset_id: 'unit', assigned_to: 'alex', version: 4, opened_at: first.ended_at, status: 'closed',
  fix_record_id: 'latest', fix_record_ids: ['latest', report.id],
  ended_diagnoses: [{ ...first, id: 'after', reason: 'other', ended_at: '2026-12-10T15:00:00Z' }, first],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockOnline.mockReturnValue(true);
  mockSaved.mockReturnValue({});
  mockJob.mockReturnValue({ data: job });
});

it('limits the report to diagnoses already ended by the time it was signed', async () => {
  await render(<ReportVisitLogs report={report} userId="alex" permitted />);
  expect(mockJob).toHaveBeenCalledWith('job');
  expect(screen.getByRole('button', { name: /^Earlier visit log, Escalated to someone else/ })).toBeVisible();
  expect(screen.queryByText('Earlier visit logs')).toBeNull();
});

it('can check the author’s own job when the unit history has not loaded', async () => {
  await render(<ReportVisitLogs report={report} userId="alex" />);
  expect(screen.getByRole('button', { name: /^Earlier visit log/ })).toBeVisible();
});

it('honours a current refusal from unit history even for the original author', async () => {
  await render(<ReportVisitLogs report={report} userId="alex" permitted={false} />);
  expect(mockJob).not.toHaveBeenCalledWith('job');
  expect(screen.queryByText(/Earlier visit/)).toBeNull();
});

it('does not use a unit report to request another technician’s job', async () => {
  await render(<ReportVisitLogs report={report} userId="other" permitted={false} />);
  expect(mockJob).not.toHaveBeenCalledWith('job');
  expect(screen.queryByText(/Earlier visit/)).toBeNull();
});

const latest = { ...report, id: 'latest' };

it('explains why the only report on a reopened job is earlier and links back to the job', async () => {
  const single = { ...job, fix_record_ids: undefined };
  await render(<EarlierReports job={single} />);
  expect(screen.queryByText(/Earlier repair/)).toBeNull();
  await screen.rerender(<EarlierReports job={{ ...single, status: 'open' }} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Earlier repair report, Before this job reopened' }));
  expect(router.push).toHaveBeenCalledWith({
    pathname: '/fix/[id]',
    params: { id: latest.id, earlierJob: job.id, earlierUnit: job.asset_id },
  });
});

it('can open the earlier repair on the same order without a direct link', async () => {
  await render(<ReportVisitLogs report={latest} userId="alex" permitted />);
  await fireEvent.press(screen.getByRole('button', { name: 'Earlier repair report, Report 1 of 2 on this job' }));
  expect(router.push).toHaveBeenCalledWith({
    pathname: '/fix/[id]',
    params: { id: report.id, fromReport: 'true', earlierJob: job.id, earlierUnit: job.asset_id },
  });
});

it('numbers confirmed reports in visit order and never offers a later or current report as earlier', async () => {
  mockJob.mockReturnValue({ data: { ...job, fix_record_ids: ['latest', report.id, 'second', 'first'] } });
  await render(<ReportVisitLogs report={report} userId="alex" permitted />);
  const expand = screen.getByRole('button', { name: 'Earlier repair reports, 2' });
  expect(screen.queryByText('Report 2 of 4')).toBeNull();
  await fireEvent.press(expand);
  expect(screen.queryByText(/Report [34] of 4/)).toBeNull();
  expect(screen.getByText('Report 1 of 4')).toBeVisible();
  await fireEvent.press(screen.getByRole('button', { name: 'Report 2 of 4' }));
  expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ id: 'second' }) }));
});

it.each([
  { data: job, error: new ApiError(403, null) },
  { data: { ...job, assigned_to: 'someone-else' } },
  { data: { ...job, asset_id: 'another-unit' } },
  { data: { ...job, id: 'another-job' } },
  { data: { ...job, fix_record_ids: ['latest', 'latest'] } },
  { data: { ...job, fix_record_ids: ['latest', ''] } },
  { data: { ...job, fix_record_ids: [report.id, 'latest'] } },
])('hides the list when access, assignment or the order of reports is uncertain', async state => {
  mockJob.mockReturnValue(state);
  await render(<ReportVisitLogs report={latest} userId="alex" permitted />);
  expect(screen.queryByText(/Earlier repair/)).toBeNull();
});

it('withholds the earlier repair after an explicit unit history refusal', async () => {
  await render(<ReportVisitLogs report={latest} userId="alex" permitted={false} />);
  expect(screen.queryByText(/Earlier repair/)).toBeNull();
});

it('only opens a saved repair linked to this order and unit while offline', async () => {
  mockOnline.mockReturnValue(false);
  const links = { jobs: new Set(['job']), reports: new Map([[report.id, 'different']]) };
  mockSaved.mockReturnValue({ data: links });
  const view = <ReportVisitLogs report={latest} userId="alex" permitted />;
  await render(view);
  expect(mockSaved).toHaveBeenCalledWith('unit', true);
  expect(screen.queryByRole('button', { name: /^Earlier repair/ })).toBeNull();
  expect(screen.getByText(/Reconnect/)).toBeVisible();
  mockSaved.mockReturnValue({ data: { ...links, reports: new Map([[report.id, 'job']]) } });
  await screen.rerender(<ReportVisitLogs report={latest} userId="alex" permitted />);
  expect(screen.getByRole('button', { name: /^Earlier repair/ })).toBeVisible();
});

it.each([
  { data: { ...job, asset_id: 'wrong-unit' } },
  { data: { ...job, assigned_to: 'other' } },
  { data: { ...job, id: 'wrong-job' } },
  { data: { ...job, fix_record_ids: ['latest'] } },
  { data: job, error: new ApiError(403, null) },
])('withholds visits on a mismatched or refused job', async state => {
  mockJob.mockReturnValue(state);
  await render(<ReportVisitLogs report={report} userId="alex" permitted />);
  expect(screen.queryByText(/Earlier visit/)).toBeNull();
});
