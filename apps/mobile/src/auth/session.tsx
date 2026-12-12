import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { z } from 'zod';

import { ApiClient } from '@/api/client';
import { getMe, signOut as revokeSession, startSignIn, verifySignIn } from '@/api/endpoints';
import { MeSchema, type Tenant, type User } from '@/api/schemas';
import { apiBaseUrl, appVersion } from '@/config';

import { credentialStore } from './credentials';

const tokenKey = 'dd.token';
const profileKey = 'dd.profile';
const deviceKey = 'dd.device';

const profileSchema = MeSchema.pick({ user: true, tenant: true }).extend({ expiresAt: z.iso.datetime({ offset: true }).nullable() })
  .refine(({ user, tenant }) => user.active && user.id.trim() !== '' && tenant.id.trim() !== '');
type Profile = z.infer<typeof profileSchema>;

export type SignOutReason = 'expired' | 'signedOut';
export type SignOutCleanup = (reason: SignOutReason) => Promise<void> | void;

export type SessionState =
  | { status: 'loading' }
  | { status: 'signedOut'; reason: 'expired' | 'signedOut' | null }
  | ({ status: 'signedIn' } & Profile);

type SessionContextValue = {
  state: SessionState;
  api: ApiClient;
  upgradeRequired: boolean;
  requestCode: (email: string) => Promise<void>;
  verifyCode: (email: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  /**
   * Registers work to run when someone signs out ('signedOut') or the server
   * ends the session ('expired').
   */
  onSignOut: (cleanup: SignOutCleanup) => () => void;
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) {
    throw new Error('useSession must be used inside SessionProvider');
  }
  return value;
}

export function useApi(): ApiClient {
  return useSession().api;
}

/** The signed-in user and tenant. Only call from screens behind the sign-in guard. */
export function useSignedIn(): { user: User; tenant: Tenant } {
  const { state } = useSession();
  if (state.status !== 'signedIn') {
    throw new Error('useSignedIn used while signed out');
  }
  return state;
}

async function readDeviceProof(email: string): Promise<string | null> {
  const raw = await credentialStore.get(deviceKey);
  if (!raw) {
    return null;
  }
  try {
    const stored = JSON.parse(raw) as { email?: string; proof?: string };
    return stored.email === email && typeof stored.proof === 'string' && stored.proof ? stored.proof : null;
  } catch {
    return null;
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Holds the token and sign-out work outside React state: the API client reads
 * the token on every request, and a 401 can end the session from anywhere.
 */
class AuthCore {
  private active: { token: string; profile: Profile } | null = null;
  private writingProfile: Promise<void> | null = null;
  readonly api: ApiClient;
  private readonly cleanups = new Set<SignOutCleanup>();
  private ending = false;

  constructor(private readonly events: { ready: (profile: Profile) => void; ended: (reason: SignOutReason) => void; upgradeRequired: () => void }) {
    this.api = new ApiClient({
      baseUrl: apiBaseUrl,
      appVersion,
      getToken: () => this.active?.token ?? null,
      onUnauthorized: () => {
        if (this.active) {
          void this.end('expired');
        }
      },
      onUpgradeRequired: () => this.events.upgradeRequired(),
    });
  }

  begin(token: string, profile: Profile): void {
    this.active = { token, profile };
    this.events.ready(profile);
  }

  async refreshProfile(): Promise<void> {
    const current = this.active;
    if (!current || this.ending) return;
    const { user, tenant, expiresAt } = current.profile;
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) return this.end('expired');

    const me = await getMe(this.api);
    if (this.active !== current || this.ending) return;
    // Team history and reports can be cached under the old permissions.
    // Lock those reads before showing any changes in access.
    if (!me.user.active || user.id !== me.user.id || user.role !== me.user.role || tenant.id !== me.tenant.id) {
      return this.end('expired');
    }
    const fresh = profileSchema.parse({ user: me.user, tenant: me.tenant, expiresAt: me.expires_at ?? expiresAt });
    if (fresh.expiresAt && Date.parse(fresh.expiresAt) <= Date.now()) return this.end('expired');
    const value = JSON.stringify(fresh);
    if (this.writingProfile || value === JSON.stringify(current.profile)) return;
    this.writingProfile = credentialStore.set(profileKey, value);
    try {
      await this.writingProfile;
      if (!this.ending && this.active === current) this.begin(current.token, fresh);
    } finally {
      this.writingProfile = null;
    }
  }

  async end(reason: SignOutReason): Promise<void> {
    if (this.ending) {
      return;
    }
    this.ending = true;
    try {
      if (reason === 'signedOut') await revokeSession(this.api).catch(() => undefined);
      this.active = null;
      // A late keychain write must finish before credentials are removed.
      await this.writingProfile?.catch(() => undefined);
      await Promise.allSettled([credentialStore.remove(tokenKey), credentialStore.remove(profileKey)]);
      await Promise.allSettled([...this.cleanups].map(async (cleanup) => cleanup(reason)));
      this.events.ended(reason);
    } finally {
      this.ending = false;
    }
  }

  onSignOut(cleanup: SignOutCleanup): () => void {
    this.cleanups.add(cleanup);
    return () => {
      this.cleanups.delete(cleanup);
    };
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [core] = useState(
    () => new AuthCore({
      ready: profile => setState({ status: 'signedIn', ...profile }),
      ended: reason => setState({ status: 'signedOut', reason }),
      upgradeRequired: () => setUpgradeRequired(true),
    }),
  );
  const api = core.api;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [storedToken, storedProfile] = await Promise.all([credentialStore.get(tokenKey), credentialStore.get(profileKey)]);
      if (cancelled) {
        return;
      }
      if (!storedToken) {
        setState({ status: 'signedOut', reason: null });
        return;
      }
      try {
        const profile = profileSchema.parse(storedProfile && JSON.parse(storedProfile));
        if (profile.expiresAt && Date.parse(profile.expiresAt) <= Date.now()) {
          await core.end('expired');
          return;
        }
        core.begin(storedToken, profile);
      } catch {
        await core.end('expired');
      }
    })().catch(() => setState({ status: 'signedOut', reason: null }));
    return () => {
      cancelled = true;
    };
  }, [core]);

  const requestCode = useCallback(
    async (email: string) => {
      const address = normalizeEmail(email);
      await startSignIn(api, address, await readDeviceProof(address));
    },
    [api],
  );

  const verifyCode = useCallback(
    async (email: string, code: string) => {
      const address = normalizeEmail(email);
      const result = await verifySignIn(api, address, code, await readDeviceProof(address));
      const profile = profileSchema.parse({ user: result.user, tenant: result.tenant, expiresAt: result.expires_at ?? null });
      // The token commits the sign-in. An interrupted write must never pair a
      // new token with an older technician's profile, or the reverse.
      await credentialStore.remove(tokenKey);
      await credentialStore.set(profileKey, JSON.stringify(profile));
      if (result.device_proof) {
        await credentialStore.set(deviceKey, JSON.stringify({ email: address, proof: result.device_proof }));
      }
      await credentialStore.set(tokenKey, result.token);
      core.begin(result.token, profile);
    },
    [api, core],
  );

  const signOut = useCallback(() => core.end('signedOut'), [core]);

  const refreshProfile = useCallback(() => core.refreshProfile(), [core]);
  const expiresAt = state.status === 'signedIn' ? state.expiresAt : null;
  useEffect(() => {
    if (!expiresAt) return;
    const deadline = Date.parse(expiresAt);
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      const remaining = deadline - Date.now();
      if (remaining <= 0) void core.refreshProfile().catch(() => undefined);
      // A 30-day bearer session exceeds the largest JS timer delay.
      else timer = setTimeout(check, Math.min(remaining, 86_400_000));
    }
    check();
    return () => clearTimeout(timer);
  }, [core, expiresAt]);

  const onSignOut = useCallback((cleanup: SignOutCleanup) => core.onSignOut(cleanup), [core]);

  const value = useMemo(
    () => ({ state, api, upgradeRequired, requestCode, verifyCode, signOut, refreshProfile, onSignOut }),
    [state, api, upgradeRequired, requestCode, verifyCode, signOut, refreshProfile, onSignOut],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
