import { render, screen } from '@testing-library/react-native';

import { ApiError } from '@/api/errors';
import type { JobDetail } from '@/api/schemas';

import { ReportVisitLogs } from './ReportVisitLogs';

const mockJob = jest.fn();
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/auth/session', () => ({}));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
jest.mock('@/features/jobs/queries', () => ({ useJob: (id?: string) => mockJob(id) }));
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
  mockJob.mockReset().mockReturnValue({ data: job });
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
