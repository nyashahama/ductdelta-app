import { fireEvent, render, screen } from '@testing-library/react-native';

import { VisitIssue } from './VisitNotes';

jest.mock('./VisitPhoto', () => ({ VisitPhoto: () => null }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/haptics', () => ({ haptics: { tap: jest.fn(), press: jest.fn() } }));
jest.mock('react-native-reanimated', () => ({
  createAnimatedComponent: (component: unknown) => component,
  useSharedValue: () => ({ set: jest.fn() }),
  useReducedMotion: () => true,
  useAnimatedStyle: () => ({}),
}));

it('keeps the serial selectable on its own when the technician expands the reported symptom', async () => {
  const text = 'Weak airflow in the west office after lunch. It only happens when both offices are occupied and clears overnight.';
  const serial = 'AC2291047';
  await render(<VisitIssue text={text} equipment="Aurora Comfort AR-48TC" serial={serial} />);
  expect(screen.queryByText(text)).toBeNull();
  expect(screen.getByText(serial)).toHaveProp('selectable', true);
  await fireEvent.press(screen.getByRole('button', { name: 'Show full symptom' }));
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByText(serial)).toHaveProp('selectable', true);
});
