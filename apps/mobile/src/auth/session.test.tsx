import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { ApiError } from '@/api/errors';

import { SessionProvider, useSession } from './session';

const mockStored = new Map<string, string>();
const mockReadDenied = new Set<string>();
const mockRemoveDenied = new Set<string>();
const mockFullOnce = new Set<string>();
const mockDenied = new Set<string>();
const clearPhone = jest.fn();
const mockVerify = jest.fn();
const mockMe = jest.fn();
const mockRevoke = jest.fn();

jest.mock('./credentials', () => ({
  credentialStore: {
    get: async (key: string) => {
      if (mockReadDenied.has(key)) throw new Error('Locked');
      return mockStored.get(key) ?? null;
    },
    set: async (key: string, value: string) => {
      if (mockDenied.has(key) || mockFullOnce.delete(key)) throw new Error('Storage full');
      mockStored.set(key, value);
    },
    remove: async (key: string) => {
      if (mockRemoveDenied.has(key)) throw new Error('Locked');
      mockStored.delete(key);
    },
  },
}));
jest.mock('@/config', () => ({ apiBaseUrl: 'https://service.test', appVersion: '1.0.0' }));
jest.mock('@/api/endpoints', () => ({ getMe: () => mockMe(), verifySignIn: () => mockVerify(), signOut: () => mockRevoke() }));

const userId = '01999724-7596-7707-8a20-fd53f31d5d01';
const otherId = '01999724-7596-7707-8a20-fd53f31d5d02';
const profile = {
  user: { id: userId, email: 'tech@example.test', active: true, role: 'tech', name: 'Tech', version: 1 },
  tenant: { id: '01999724-7596-7707-8a20-fd53f31d5d03', name: 'Test', time_zone: 'UTC', unit_system: 'metric' },
  expiresAt: '2099-02-05T10:30:00Z',
};

beforeEach(() => {
  clearPhone.mockReset().mockResolvedValue(undefined);
  mockStored.clear();
  mockReadDenied.clear();
  mockRemoveDenied.clear();
  mockFullOnce.clear();
  mockDenied.clear();
  mockMe.mockReset().mockResolvedValue(profile);
  mockRevoke.mockReset().mockResolvedValue(undefined);
  mockVerify.mockResolvedValue({ ...profile, token: 'session', expires_at: profile.expiresAt });
});

async function openPhone() {
  const session = await renderHook(useSession, {
    wrapper: ({ children }: { children: ReactNode }) => <SessionProvider clearPhone={clearPhone}>{children}</SessionProvider>,
  });
  await waitFor(() => expect(session.result.current.state.status).not.toMatch(/^(loading|cleaningUp)$/));
  return session;
}

it.each([
  ['missing account details', { user: {}, tenant: {} }],
  ['a damaged account identifier', { ...profile, user: { ...profile.user, id: '*' } }],
  ['a damaged company identifier', { ...profile, tenant: { ...profile.tenant, id: 'wrong' } }],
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
  mockStored.set('dd.profile', JSON.stringify({ ...profile, user: { ...profile.user, id: otherId } }));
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
  expect(mockStored.has('dd.pendingExit')).toBe(false);
});

it.each([
  [new ApiError(401, { code: 'unauthenticated' }), 'signedOut'],
  [new Error('No connection'), 'unconfirmed'],
])('describes sign-out when the request fails and still clears this phone (%s)', async (error, reason) => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  mockRevoke.mockRejectedValueOnce(error);
  await act(() => phone.result.current.signOut());
  expect(phone.result.current.state).toEqual({ status: 'signedOut', reason });
  expect(mockStored.has('dd.token')).toBe(false);
  expect(mockStored.has('dd.profile')).toBe(false);
  expect(clearPhone.mock.calls).toEqual([[userId]]);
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

it('shares a foreground and reconnect check, then locks changed access after a short rate limit', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  mockMe.mockRejectedValueOnce(new ApiError(429, { code: 'rate_limited' }, 1))
    .mockResolvedValueOnce({ ...profile, user: { ...profile.user, role: 'lead' } });
  const check = phone.result.current.refreshProfile;
  await act(async () => { await Promise.all([check(), check()]); });
  expect(mockMe).toHaveBeenCalledTimes(2);
  expect(phone.result.current.state.status).toBe('signedOut');
  expect(clearPhone.mock.calls).toEqual([[null]]);
});

it('never retries an old profile check with the next account', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  mockMe.mockRejectedValueOnce(new ApiError(429, { code: 'rate_limited' }, 1));
  const check = phone.result.current.refreshProfile().catch(() => undefined);
  await act(() => phone.result.current.signOut());
  mockVerify.mockResolvedValueOnce({ ...profile, user: { ...profile.user, id: otherId }, token: 'second' });
  await act(() => phone.result.current.verifyCode('second@example.test', '000000'));
  await check;
  expect(mockMe).toHaveBeenCalledTimes(1);
  expect(phone.result.current.state).toMatchObject({ status: 'signedIn', user: { id: otherId } });
});

it.each([
  ['role change', { ...profile, user: { ...profile.user, role: 'lead' } }],
  ['different company', { ...profile, tenant: { ...profile.tenant, id: otherId } }],
  ['different account', { ...profile, user: { ...profile.user, id: otherId } }],
])('clears saved reads and keeps the private queue on a %s', async (_, changed) => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  mockMe.mockResolvedValueOnce(changed);
  await act(() => phone.result.current.refreshProfile());
  expect(clearPhone).toHaveBeenCalledWith(null);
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
  mockVerify.mockResolvedValueOnce({ ...profile, user: { ...profile.user, id: otherId }, token: 'second', expires_at: profile.expiresAt });
  await act(() => phone.result.current.verifyCode('other@example.test', '000000'));
  await act(async () => { finish(); await pending; });
  expect(phone.result.current.state).toMatchObject({ status: 'signedIn', user: { id: otherId } });
  expect(JSON.parse(mockStored.get('dd.profile')!).user.id).toBe(otherId);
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

it('never restores a signed-out technician after credential deletion fails and the app restarts', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  mockRemoveDenied.add('dd.token');
  mockRemoveDenied.add('dd.profile');
  await act(() => phone.result.current.signOut());
  await phone.unmount();
  const restarted = await openPhone();
  expect(restarted.result.current.state.status).toBe('cleanupFailed');
  mockRemoveDenied.clear();
  await act(() => restarted.result.current.retryStorage());
  expect(restarted.result.current.state.status).toBe('signedOut');
  expect(mockStored.has('dd.token')).toBe(false);
  expect(mockStored.has('dd.profile')).toBe(false);
  expect(mockStored.has('dd.pendingExit')).toBe(false);
});

it('finishes an interrupted deletion for the confirmed technician before the next sign-in', async () => {
  const phone = await openPhone();
  clearPhone.mockRejectedValueOnce(new Error('Disk full'));
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  await act(() => phone.result.current.signOut());
  expect(phone.result.current.state.status).toBe('cleanupFailed');
  await phone.unmount();
  const restarted = await openPhone();
  expect(restarted.result.current.state.status).toBe('signedOut');
  expect(clearPhone).toHaveBeenCalledTimes(2);
  expect(clearPhone).toHaveBeenLastCalledWith(userId);
});

it('retries a locked keychain before asking for a new code or replacing saved credentials', async () => {
  mockStored.set('dd.token', 'session');
  mockStored.set('dd.profile', JSON.stringify(profile));
  mockReadDenied.add('dd.token');
  const phone = await openPhone();
  expect(phone.result.current.state.status).toBe('restoreFailed');
  mockReadDenied.clear();
  await act(() => phone.result.current.retryStorage());
  await waitFor(() => expect(phone.result.current.state.status).toBe('signedIn'));
});

it('frees space and completes sign-out if the first cleanup marker cannot be written', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  mockFullOnce.add('dd.pendingExit');
  await act(() => phone.result.current.signOut());
  expect(mockFullOnce.size).toBe(0);
  expect(mockStored.has('dd.token')).toBe(false);
  await phone.unmount();
  const reopened = await openPhone();
  expect(reopened.result.current.state.status).toBe('signedOut');
  expect(clearPhone).toHaveBeenCalledWith(userId);
});

it('retries expired-session cleanup without discarding the technician’s drafts', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  clearPhone.mockRejectedValueOnce(new Error('Storage busy'));
  mockMe.mockResolvedValueOnce({ ...profile, user: { ...profile.user, active: false } });
  await act(() => phone.result.current.refreshProfile());
  expect(phone.result.current.state.status).toBe('cleanupFailed');
  await phone.unmount();
  const reopened = await openPhone();
  expect(reopened.result.current.state).toEqual({ status: 'signedOut', reason: 'expired' });
  expect(clearPhone.mock.calls).toEqual([[null], [null]]);
});

it('never uses an invalid cleanup marker as a pattern for deleting other accounts’ drafts', async () => {
  mockStored.set('dd.pendingExit', JSON.stringify({ discardFor: '*' }));
  mockStored.set('dd.token', 'stale');
  const phone = await openPhone();
  expect(phone.result.current.state.status).toBe('signedOut');
  expect(clearPhone.mock.calls).toEqual([[null]]);
});
