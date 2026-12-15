import { act, renderHook } from '@testing-library/react-native';

import { useServiceSummary } from './ServiceSummary';

const mockCopy = jest.fn();
const mockSuccess = jest.fn();
jest.mock('expo-clipboard', () => ({ setStringAsync: (...args: unknown[]) => mockCopy(...args) }));
jest.mock('expo-router', () => ({}));
jest.mock('@/ui', () => ({ color: { bg: { surface: 'white' } }, haptics: { success: () => mockSuccess() } }));
jest.mock('@/ui/TopBar', () => ({}));
jest.mock('@/ui/AppModal', () => ({}));

const summary = 'Harbor View Dental · Unit 3\nCleaned filter.';

it('marks the completed service report sensitive and confirms only a successful copy', async () => {
  mockCopy.mockResolvedValueOnce(true);
  const { result } = await renderHook(useServiceSummary);
  await act(() => result.current.copy(summary));
  expect(mockCopy).toHaveBeenCalledWith(summary, { android: { isSensitive: true } });
  expect(result.current.result).toEqual({ copied: true, text: summary });
  expect(mockSuccess).toHaveBeenCalledTimes(1);
  await act(() => result.current.dismiss());
  expect(result.current.result).toBeNull();
});

it('keeps the whole report available for manual copy if clipboard access fails', async () => {
  mockSuccess.mockClear();
  mockCopy.mockRejectedValueOnce(new Error('clipboard unavailable'));
  const { result } = await renderHook(useServiceSummary);
  await act(() => result.current.copy(summary));
  expect(result.current.result).toEqual({ copied: false, text: summary });
  expect(mockSuccess).not.toHaveBeenCalled();
});
