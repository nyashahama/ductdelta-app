import { act, renderHook, waitFor } from '@testing-library/react-native';

import { SessionProvider, useSession } from './session';

const mockStored = new Map<string, string>();
const mockDenied = new Set<string>();
const mockVerify = jest.fn();

jest.mock('./credentials', () => ({
  credentialStore: {
    get: async (key: string) => mockStored.get(key) ?? null,
    set: async (key: string, value: string) => {
      if (mockDenied.has(key)) throw new Error('Storage full');
      mockStored.set(key, value);
    },
    remove: async (key: string) => { mockStored.delete(key); },
  },
}));
jest.mock('@/config', () => ({ apiBaseUrl: 'https://service.test', appVersion: '1.0.0' }));
jest.mock('@/api/endpoints', () => ({ verifySignIn: () => mockVerify(), signOut: async () => undefined }));

const profile = {
  user: { id: 'u', email: 'tech@example.test', active: true, role: 'tech', name: 'Tech', version: 1 },
  tenant: { id: 'company', name: 'Test', time_zone: 'UTC', unit_system: 'metric' },
  expiresAt: '2099-02-05T10:30:00Z',
};

beforeEach(() => {
  mockStored.clear();
  mockDenied.clear();
  mockVerify.mockResolvedValue({ ...profile, token: 'session', expires_at: profile.expiresAt });
});

async function openPhone() {
  const session = await renderHook(useSession, { wrapper: SessionProvider });
  await waitFor(() => expect(session.result.current.state.status).not.toBe('loading'));
  return session;
}

it.each([
  ['missing account details', { user: {}, tenant: {} }],
  ['blank account identifier', { ...profile, user: { ...profile.user, id: '' } }],
  ['deactivated technician', { ...profile, user: { ...profile.user, active: false } }],
  ['unreadable expiry', { ...profile, expiresAt: 'unknown' }],
  ['expired sign-in', { ...profile, expiresAt: '2020-01-01T00:00:00Z' }],
])('requires sign-in again after %s', async (_, value) => {
  mockStored.set('dd.token', 'session');
  mockStored.set('dd.profile', JSON.stringify(value));
  const { result } = await openPhone();
  expect(result.current.state).toEqual({ status: 'signedOut', reason: 'expired' });
  expect(mockStored.has('dd.token')).toBe(false);
});

it('cannot reopen a partial sign-in with a new token and an old profile', async () => {
  mockStored.set('dd.profile', JSON.stringify({ ...profile, user: { ...profile.user, id: 'other-tech' } }));
  mockDenied.add('dd.profile');
  const phone = await openPhone();
  await act(async () => {
    await expect(phone.result.current.verifyCode('tech@example.test', '000000')).rejects.toThrow();
  });
  expect(mockStored.has('dd.token')).toBe(false);
  await phone.unmount();
  const reopened = await openPhone();
  expect(reopened.result.current.state.status).toBe('signedOut');
});

it('restores a complete sign-in offline and clears both credentials on explicit sign-out', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  await phone.unmount();
  const reopened = await openPhone();
  expect(reopened.result.current.state).toEqual({ status: 'signedIn', user: profile.user, tenant: profile.tenant });
  await act(() => reopened.result.current.signOut());
  expect(mockStored.has('dd.token')).toBe(false);
  expect(mockStored.has('dd.profile')).toBe(false);
});
