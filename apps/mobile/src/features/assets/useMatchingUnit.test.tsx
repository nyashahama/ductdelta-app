import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { ApiError, NetworkError } from '@/api/errors';

import { useMatchingUnit } from './useMatchingUnit';

const unit = { id: 'fan', serial: 'F11', manufacturer_text: 'AirCo' };
const mockFind = jest.fn();
const mockSaved = jest.fn(async () => ({ items: [unit], _offline: { savedAt: '2026-05-01T00:00:00Z' } }));
let mockOnline = true;
jest.mock('@/api/endpoints', () => ({ findUnit: () => mockFind() }));
jest.mock('@/offline/network', () => ({ useOnline: () => mockOnline }));
jest.mock('@/offline/DataProvider', () => ({
  useData: () => ({ cache: { savedAssets: mockSaved, rememberDirectory: async () => undefined } }),
}));
jest.mock('@/auth/session', () => ({ useApi: () => ({}), useSignedIn: () => ({ user: { id: 'tech' } }) }));

it('does not suggest a denied unit from a typed label when signal drops or a retry times out', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { networkMode: 'always' } } });
  function Provider({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  mockFind.mockRejectedValueOnce(new ApiError(403, { code: 'forbidden' }))
    .mockRejectedValueOnce(new NetworkError('no response'))
    .mockResolvedValue({ items: [unit] });
  const view = await renderHook(() => useMatchingUnit('AirCo', 'F11', null), { wrapper: Provider });
  await waitFor(() => expect(view.result.current.checking).toBe(false));
  expect(view.result.current.match).toBeNull();
  for (const online of [false, true, false]) {
    mockOnline = online;
    await view.rerender(undefined);
    await waitFor(() => expect(view.result.current.checking).toBe(false));
    expect(view.result.current.match).toBeNull();
    expect(mockSaved).not.toHaveBeenCalled();
  }
  mockOnline = true;
  await view.rerender(undefined);
  await waitFor(() => expect(view.result.current.match).toEqual({ asset: unit, saved: false }));
  mockOnline = false;
  await view.rerender(undefined);
  await waitFor(() => expect(view.result.current.match).toEqual({ asset: unit, saved: true }));
});
