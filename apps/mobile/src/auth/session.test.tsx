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
const bindWork = jest.fn();
const otherServerWork = jest.fn();
let mockServer = 'https://service.test';
let mockVersion = '1.0.0';
let mockConfigured = true;
const mockStart = jest.fn();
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
jest.mock('@/config', () => ({
  get apiBaseUrl() { return mockServer; },
  get apiConfigured() { return mockConfigured; },
  get appVersion() { return mockVersion; },
}));
jest.mock('@/api/endpoints', () => ({
  getMe: () => mockMe(),
  startSignIn: (...args: unknown[]) => mockStart(...args),
  verifySignIn: (...args: unknown[]) => mockVerify(...args),
  signOut: () => mockRevoke(),
}));

const userId = '01999724-7596-7707-8a20-fd53f31d5d01';
const otherId = '01999724-7596-7707-8a20-fd53f31d5d02';
const profile = {
  user: { id: userId, email: 'tech@example.test', active: true, role: 'tech', name: 'Tech', version: 1 },
  tenant: { id: '01999724-7596-7707-8a20-fd53f31d5d03', name: 'Test', time_zone: 'UTC', unit_system: 'metric' },
  expiresAt: '2099-02-05T10:30:00Z',
};

beforeEach(() => {
  mockServer = 'https://service.test';
  mockVersion = '1.0.0';
  mockConfigured = true;
  mockStart.mockReset().mockResolvedValue(undefined);
  clearPhone.mockReset().mockResolvedValue(undefined);
  bindWork.mockReset().mockResolvedValue(undefined);
  otherServerWork.mockReset().mockResolvedValue(false);
  mockStored.clear();
  mockReadDenied.clear();
  mockRemoveDenied.clear();
  mockFullOnce.clear();
  mockDenied.clear();
  mockMe.mockReset().mockResolvedValue(profile);
  mockRevoke.mockReset().mockResolvedValue(undefined);
  mockVerify.mockReset().mockResolvedValue({ ...profile, token: 'session', expires_at: profile.expiresAt });
});

async function openPhone() {
  const session = await renderHook(useSession, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <SessionProvider clearPhone={clearPhone} bindWork={bindWork} otherServerWork={otherServerWork}>{children}</SessionProvider>
    ),
  });
  await waitFor(() => expect(session.result.current.state.status).not.toMatch(/^(loading|cleaningUp)$/));
  return session;
}

async function retireVersion(code = 'upgrade_required') {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  const network = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ code }), { status: 426 }),
  );
  try {
    await act(async () => {
      await expect(phone.result.current.api.request('GET', '/v1/jobs')).rejects.toMatchObject({ status: 426 });
    });
    expect(phone.result.current.upgradeRequired).toBe(true);
  } finally {
    network.mockRestore();
    await phone.unmount();
  }
}

it('keeps a retired version blocked after an offline restart and restores work on the new version', async () => {
  await retireVersion();
  const offline = await openPhone();
  expect(offline.result.current.upgradeRequired).toBe(true);
  expect(offline.result.current.state.status).toBe('signedIn');
  await offline.unmount();
  mockVersion = '1.0.1';
  const updated = await openPhone();
  expect(updated.result.current.upgradeRequired).toBe(false);
  expect(updated.result.current.state.status).toBe('signedIn');
  expect(clearPhone).not.toHaveBeenCalled();
});

it('keeps the upgrade notice through an outage and removes it if the server restores support', async () => {
  await retireVersion();
  const phone = await openPhone();
  mockMe.mockRejectedValueOnce(new Error('No connection'));
  await act(async () => {
    await expect(phone.result.current.refreshProfile()).rejects.toThrow('No connection');
  });
  expect(phone.result.current.upgradeRequired).toBe(true);
  await act(() => phone.result.current.refreshProfile());
  expect(phone.result.current.upgradeRequired).toBe(false);
  await phone.unmount();
  expect((await openPhone()).result.current.upgradeRequired).toBe(false);
  expect(clearPhone).not.toHaveBeenCalled();
});

it('does not carry a retired build over to another server', async () => {
  await retireVersion();
  mockServer = 'https://other.test';
  const other = await openPhone();
  expect(other.result.current.upgradeRequired).toBe(false);
  expect(other.result.current.state.status).toBe('signedOut');
});

it('returns to sign in if the saved session has expired when support resumes', async () => {
  await retireVersion();
  const phone = await openPhone();
  const network = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ code: 'unauthenticated' }), { status: 401 }),
  );
  try {
    await act(async () => {
      await expect(phone.result.current.api.request('GET', '/v1/me')).rejects.toMatchObject({ status: 401 });
    });
    await waitFor(() => expect(phone.result.current.state.status).toBe('signedOut'));
    expect(phone.result.current.upgradeRequired).toBe(false);
    expect(clearPhone).toHaveBeenCalledWith(null);
  } finally {
    network.mockRestore();
  }
});

it('does not treat a late profile reply from before the retirement as restored support', async () => {
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  let finish!: (me: typeof profile) => void;
  mockMe.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const check = phone.result.current.refreshProfile();
  const network = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ code: 'upgrade_required' }), { status: 426 }),
  );
  try {
    await act(async () => {
      await expect(phone.result.current.api.request('GET', '/v1/jobs')).rejects.toMatchObject({ status: 426 });
      finish({ ...profile, user: { ...profile.user, name: 'Updated' } });
      await check;
    });
    expect(phone.result.current.upgradeRequired).toBe(true);
    await phone.unmount();
    expect((await openPhone()).result.current.upgradeRequired).toBe(true);
  } finally {
    network.mockRestore();
  }
});

it('does not persist an unrecognized 426 from a network intermediary', async () => {
  await retireVersion('upgrade_transport');
  expect((await openPhone()).result.current.upgradeRequired).toBe(false);
});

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
  mockStored.set('dd.profile', JSON.stringify({ ...value, apiOrigin: mockServer }));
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
  expect(clearPhone.mock.calls).toEqual([[{ userId, apiOrigin: mockServer }]]);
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
  expect(clearPhone).toHaveBeenLastCalledWith({ userId, apiOrigin: mockServer });
});

it('ties pending work and an interrupted sign-out to the previous build address', async () => {
  const apiOrigin = mockServer;
  mockStored.set('dd.token', 'session');
  mockStored.set('dd.profile', JSON.stringify({ ...profile, apiOrigin }));
  mockServer = 'https://other.test';
  const changed = await openPhone();
  expect(bindWork).toHaveBeenCalledWith(apiOrigin);
  expect(changed.result.current.state.status).toBe('signedOut');
  await changed.unmount();

  mockServer = apiOrigin;
  const phone = await openPhone();
  await act(() => phone.result.current.verifyCode('tech@example.test', '000000'));
  clearPhone.mockRejectedValueOnce(new Error('Disk full'));
  await act(() => phone.result.current.signOut());
  await phone.unmount();
  mockServer = 'https://other.test';
  const restarted = await openPhone();
  expect(restarted.result.current.state.status).toBe('signedOut');
  expect(bindWork).toHaveBeenLastCalledWith(apiOrigin);
  expect(clearPhone).toHaveBeenLastCalledWith({ userId, apiOrigin });
});

it('keeps credentials untouched if it cannot protect work during an update', async () => {
  mockStored.set('dd.token', 'session');
  mockStored.set('dd.profile', JSON.stringify({ ...profile, apiOrigin: mockServer }));
  bindWork.mockRejectedValueOnce(new Error('Storage locked'));
  const phone = await openPhone();
  expect(phone.result.current.state.status).toBe('restoreFailed');
  expect(mockStored.get('dd.token')).toBe('session');
  await act(() => phone.result.current.retryStorage());
  await waitFor(() => expect(phone.result.current.state.status).toBe('signedIn'));
});

it('retries a locked keychain before asking for a new code or replacing saved credentials', async () => {
  mockStored.set('dd.token', 'session');
  mockStored.set('dd.profile', JSON.stringify({ ...profile, apiOrigin: mockServer }));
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
  expect(clearPhone).toHaveBeenCalledWith({ userId, apiOrigin: mockServer });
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

it('requires sign-in at a new API address before restoring any account or sending device proof', async () => {
  const phone = await openPhone();
  const email = profile.user.email;
  mockVerify.mockResolvedValueOnce({ ...profile, token: 'first', device_proof: 'first-proof' });
  await act(() => phone.result.current.verifyCode(email, '000000'));
  mockMe.mockResolvedValueOnce({ ...profile, expires_at: profile.expiresAt });
  await act(() => phone.result.current.refreshProfile());
  await phone.unmount();
  const same = await openPhone();
  expect(same.result.current.state.status).toBe('signedIn');
  await same.unmount();

  mockServer = 'https://other.test';
  const changed = await openPhone();
  expect(changed.result.current.api.url('/v1/me')).toBe('https://other.test/v1/me');
  expect(changed.result.current.api.headers().Authorization).toBeUndefined();
  expect(changed.result.current.state).toEqual({ status: 'signedOut', reason: 'serverChanged' });
  expect(mockStored.has('dd.token')).toBe(false);
  expect(mockRevoke).not.toHaveBeenCalled();
  expect(clearPhone).toHaveBeenCalledWith(null);
  await act(() => changed.result.current.requestCode(email));
  await act(() => changed.result.current.verifyCode(email, '222222'));
  expect(mockStart).toHaveBeenLastCalledWith(expect.anything(), email, null);
  expect(mockVerify).toHaveBeenLastCalledWith(expect.anything(), email, '222222', null);
});

it('keeps the server recovery notice after a restart with no credentials while earlier work remains', async () => {
  otherServerWork.mockResolvedValueOnce(true);
  const first = await openPhone();
  expect(first.result.current.state).toEqual({ status: 'signedOut', reason: 'serverChanged' });
  expect(first.result.current.api.headers().Authorization).toBeUndefined();
  expect(clearPhone).not.toHaveBeenCalled();
  await first.unmount();
  const restored = await openPhone();
  expect(restored.result.current.state).toEqual({ status: 'signedOut', reason: null });
});

it.each([false, true])('keeps the original server through interrupted cleanup (restart %s)', async restart => {
  const original = mockServer;
  mockStored.set('dd.profile', JSON.stringify({ ...profile, apiOrigin: original }));
  mockStored.set('dd.token', 'old');
  mockServer = 'https://different.example.test';
  clearPhone.mockRejectedValueOnce(new Error('Storage busy'));
  let phone = await openPhone();
  expect(phone.result.current.state.status).toBe('cleanupFailed');
  expect(mockStored.has('dd.profile')).toBe(false);
  expect(JSON.parse(mockStored.get('dd.pendingExit')!)).toEqual({ apiOrigin: original, discardFor: null });
  if (restart) {
    await phone.unmount();
    phone = await openPhone();
  } else {
    await act(async () => phone.result.current.retryStorage());
  }
  expect(phone.result.current.state).toEqual({ status: 'signedOut', reason: 'serverChanged' });
  expect(clearPhone.mock.calls).toEqual([[null], [null]]);
  expect(bindWork).toHaveBeenLastCalledWith(original);
  expect(mockRevoke).not.toHaveBeenCalled();
  await act(() => phone.result.current.verifyCode(profile.user.email, '555555'));
  mockMe.mockResolvedValueOnce({ ...profile, user: { ...profile.user, active: false } });
  await act(() => phone.result.current.refreshProfile());
  expect(phone.result.current.state).toEqual({ status: 'signedOut', reason: 'expired' });
});

it('retains a device proof only for the same account at the issuing server', async () => {
  const phone = await openPhone();
  const email = profile.user.email;
  mockVerify.mockResolvedValueOnce({ ...profile, token: 'first', device_proof: 'first-proof' });
  await act(() => phone.result.current.verifyCode(email, '000000'));
  await act(() => phone.result.current.signOut());
  await act(() => phone.result.current.requestCode(email));
  expect(mockStart).toHaveBeenLastCalledWith(expect.anything(), email, 'first-proof');
  await act(() => phone.result.current.requestCode('another@example.test'));
  expect(mockStart).toHaveBeenLastCalledWith(expect.anything(), 'another@example.test', null);
  await phone.unmount();
  mockServer = 'https://other.test';
  const changed = await openPhone();
  await act(() => changed.result.current.requestCode(email));
  expect(mockStart).toHaveBeenLastCalledWith(expect.anything(), email, null);
});

it('asks for a new code on a phone with no record of the issuing server and keeps its unsent work', async () => {
  mockStored.set('dd.profile', JSON.stringify(profile));
  mockStored.set('dd.token', 'earlier');
  mockStored.set('dd.device', JSON.stringify({ email: profile.user.email, proof: 'earlier-device' }));
  const phone = await openPhone();
  expect(phone.result.current.state.status).toBe('signedOut');
  expect(clearPhone).toHaveBeenCalledWith(null);
  await act(() => phone.result.current.requestCode(profile.user.email));
  expect(mockStart).toHaveBeenCalledWith(expect.anything(), profile.user.email, null);
});

it.each([
  [true, 'signedIn'],
  [false, 'signedOut'],
])('distinguishes the same-origin web build from a phone missing its API address (configured %s)', async (configured, expected) => {
  mockServer = '';
  mockConfigured = configured;
  mockStored.set('dd.profile', JSON.stringify(profile));
  mockStored.set('dd.token', 'earlier');
  const phone = await openPhone();
  expect(phone.result.current.state.status).toBe(expected);
});
