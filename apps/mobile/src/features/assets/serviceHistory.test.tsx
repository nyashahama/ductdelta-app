import { fireEvent, render, screen, within } from '@testing-library/react-native';

import AssetScreen from '@/app/asset/[id]';

const mockVisit = jest.fn();
const mockUnit = jest.fn();
const mockSaved = jest.fn();
const mockOptions = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockOptions(), useCanGoBack: () => true, Stack: { Screen: () => null },
  router: { push: (href: unknown) => mockVisit(href) },
}));
jest.mock('@/features/jobs/queries', () => ({ useAsset: () => mockUnit(), useSavedUnitLinks: () => mockSaved() }));
jest.mock('@/features/capture/PhotoViewer', () => ({}));
jest.mock('@/features/assets/SiteAddress', () => ({ SiteAddress: () => null }));
jest.mock('@/offline/network', () => ({ useOnline: () => true }));
jest.mock('@/ui/Photo', () => ({ Photo: () => null }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: (value: number) => ({ value }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

const earlier = {
  job_id: 'first', opened_at: '2026-12-13T03:30:04Z', reported_fault: 'Low air flow',
  status: 'cancelled', can_open_job: true,
};
const later = { ...earlier, job_id: 'second', opened_at: '2026-12-13T03:30:05Z' };
const asset = { id: 'u', model_text: 'WT-20', serial: 'WT-333', history: [later, earlier] };

beforeEach(() => {
  jest.clearAllMocks();
  mockUnit.mockReturnValue({ data: asset });
  mockSaved.mockReturnValue({ data: { jobs: new Set(['first', 'second']), reports: new Map() } });
  mockOptions.mockReturnValue({ id: 'u', view: 'history', fromVisit: 'true' });
});

it.each(['live', 'saved', 'partial'])('distinguishes both cancelled calls in %s service history', async source => {
  if (source !== 'live') {
    mockUnit.mockReturnValue({ data: { ...asset, _offline: { savedAt: later.opened_at, partial: source === 'partial' } } });
  }
  await render(<AssetScreen />);
  const first = screen.getByRole('button', { name: /Low air flow.*Cancelled.*Opened 13 Dec 2026, 03:30:04/ });
  expect(within(first).getByText(/03:30:04/)).toBeVisible();
  expect(within(first).getByText(/Cancelled/)).toBeVisible();
  expect(screen.getByRole('button', { name: /Low air flow.*Cancelled.*03:30:05/ })).toBeVisible();
  await fireEvent.press(first);
  expect(mockVisit).toHaveBeenCalledWith({ pathname: '/job/[id]', params: { id: 'first' } });
});

it('opens the right earlier repair when both diagnoses have the same cause', async () => {
  const repairs = asset.history.map(visit => ({
    ...visit, root_cause: 'Loose belt', status: 'closed', fix_record_id: 'repair-' + visit.job_id,
  }));
  mockOptions.mockReturnValue({ id: 'u' });
  mockUnit.mockReturnValue({ data: { ...asset, history: repairs } });
  await render(<AssetScreen />);
  const second = screen.getByRole('button', { name: /Loose belt.*03:30:05/ });
  expect(within(second).getByText(/03:30:05/)).toBeVisible();
  await fireEvent.press(second);
  expect(mockVisit).toHaveBeenCalledWith({ pathname: '/fix/[id]', params: { id: 'repair-second', fromUnit: 'summary' } });
});

it('retains a full shared summary and status without adding a navigation action', async () => {
  const reason = 'Motor noise louder after repair. '.repeat(6).trim();
  mockUnit.mockReturnValue({ data: { ...asset, history: [
    { ...earlier, can_open_job: false, reported_fault: reason, root_cause: 'Damaged fan' },
  ] } });
  await render(<AssetScreen />);
  expect(screen.queryByRole('button', { name: /Motor noise/ })).toBeNull();
  expect(screen.getByText(reason)).toBeVisible();
  expect(screen.getByText(/Damaged fan/)).toBeVisible();
  expect(screen.getByText(/Cancelled/)).toBeVisible();
});
