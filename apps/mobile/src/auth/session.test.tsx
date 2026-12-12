import { act, renderHook, waitFor } from '@testing-library/react-native';

import { SessionProvider, useSession } from './session';

const mockStored = new Map<string, string>();
const mockDenied = new Set<string>();
const mockVerify = jest.fn();
const mockMe = jest.fn();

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
jest.mock('@/api/endpoints', () => ({ getMe: () => mockMe(), verifySignIn: () => mockVerify(), signOut: async () => undefined }));

const profile = {
  user: { id: 'u', email: 'tech@example.test', active: true, role: 'tech', name: 'Tech', version: 1 },
  tenant: { id: 'company', name: 'Test', time_zone: 'UTC', unit_system: 'metric' },
  expiresAt: '2099-02-05T10:30:00Z',
};

beforeEach(() => {
  mockStored.clear();
  mockDenied.clear();
  mockMe.mockReset().mockResolvedValue(profile);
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
  expect(reopened.result.current.state).toEqual({ status: 'signedIn', ...profile });
  await act(() => reopened.result.current.signOut());
  expect(mockStored.has('dd.token')).toBe(false);
  expect(mockStored.has('dd.profile')).toBe(false);
});

it('uses the server’s renewed expiry and retains it if a later lookup cannot connect', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  const renewed = '2099-02-17T17:00:00Z';
  mockMe.mockResolvedValueOnce({ ...profile, user: { ...profile.user, name: 'Riya' }, expires_at: renewed });
  await act(() => phone.result.current.refreshProfile());
  expect(phone.result.current.state).toMatchObject({ status: 'signedIn', user: { name: 'Riya' } });
  expect(JSON.parse(mockStored.get('dd.profile')!)).toMatchObject({ expiresAt: renewed });
  mockMe.mockRejectedValueOnce(new Error('Offline'));
  await act(async () => { await phone.result.current.refreshProfile().catch(() => undefined); });
  expect(JSON.parse(mockStored.get('dd.profile')!)).toMatchObject({ expiresAt: renewed });
  expect(phone.result.current.state.status).toBe('signedIn');
});

it.each([
  ['role change', { ...profile, user: { ...profile.user, role: 'lead' } }],
  ['different company', { ...profile, tenant: { ...profile.tenant, id: 'other' } }],
  ['different account', { ...profile, user: { ...profile.user, id: 'other' } }],
])('clears saved reads and keeps the private queue on a %s', async (_, changed) => {
  const phone = await openPhone();
  const cleanup = jest.fn();
  phone.result.current.onSignOut(cleanup);
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  mockMe.mockResolvedValueOnce(changed);
  await act(() => phone.result.current.refreshProfile());
  expect(cleanup).toHaveBeenCalledWith('expired');
  expect(phone.result.current.state.status).toBe('signedOut');
  expect(mockStored.has('dd.token')).toBe(false);
});

it('ignores an old profile response after another technician signs in', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  let finish!: () => void;
  mockMe.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(profile); }));
  const pending = phone.result.current.refreshProfile();
  await act(() => phone.result.current.signOut());
  mockVerify.mockResolvedValueOnce({ ...profile, user: { ...profile.user, id: 'u2' }, token: 'second', expires_at: profile.expiresAt });
  await act(() => phone.result.current.verifyCode('other@example.test', '000000'));
  await act(async () => { finish(); await pending; });
  expect(phone.result.current.state).toMatchObject({ status: 'signedIn', user: { id: 'u2' } });
  expect(JSON.parse(mockStored.get('dd.profile')!).user.id).toBe('u2');
});

it('locks the open app at the known expiry even without a server response', async () => {
  const phone = await openPhone();
  jest.useFakeTimers();
  try {
    mockVerify.mockResolvedValueOnce({ ...profile, token: 'session', expires_at: new Date(Date.now() + 1500).toISOString() });
    await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
    await act(async () => { await jest.advanceTimersByTimeAsync(1499); });
    expect(phone.result.current.state.status).toBe('signedIn');
    await act(async () => { await jest.advanceTimersByTimeAsync(1); });
    expect(phone.result.current.state).toEqual({ status: 'signedOut', reason: 'expired' });
  } finally {
    jest.useRealTimers();
  }
});
