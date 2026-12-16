import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { z } from 'zod';

import { ApiClient } from '@/api/client';
import { getMe, signOut as revokeSession, startSignIn, verifySignIn } from '@/api/endpoints';
import { ApiError, retryShortLimit } from '@/api/errors';
import { TenantSchema, UserSchema, type Tenant, type User } from '@/api/schemas';
import { apiBaseUrl, apiConfigured, appVersion } from '@/config';

import { credentialStore } from './credentials';

const tokenKey = 'dd.token';
const profileKey = 'dd.profile';
const deviceKey = 'dd.device';
const exitKey = 'dd.pendingExit';

const profileSchema = z.object({
  user: UserSchema.extend({ id: z.uuid(), active: z.literal(true) }),
  tenant: TenantSchema.extend({ id: z.uuid() }),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
});
type Profile = z.infer<typeof profileSchema>;
type Login = { token: string; profile: Profile };

export type SignOutReason = 'expired' | 'serverChanged' | 'signedOut' | 'unconfirmed';
export type WorkAccount = { userId: string; apiOrigin: string };
type ClearPhone = (discardFor: WorkAccount | null) => Promise<void>;
const interruptedExit = z.strictObject({ discardFor: z.uuid().nullable(), apiOrigin: z.string().optional() });
const issuer = z.object({ apiOrigin: z.string().min(1) });

export type SessionState =
  | { status: 'loading' | 'cleaningUp' | 'cleanupFailed' | 'restoreFailed' }
  | { status: 'signedOut'; reason: SignOutReason | null }
  | ({ status: 'signedIn' } & Profile);

type SessionContextValue = {
  state: SessionState;
  api: ApiClient;
  upgradeRequired: boolean;
  requestCode: (email: string) => Promise<void>;
  verifyCode: (email: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  retryStorage: () => Promise<void>;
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

function parseStored(value: string | null): unknown {
  try {
    return value && JSON.parse(value);
  } catch {
    return null;
  }
}

// A signed app update can change the configured server without replacing
// the phone's keystore. Web storage is already isolated by browser origin.
function issuedHere(value: unknown): value is Record<string, unknown> {
  if (!apiConfigured || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  return 'apiOrigin' in value ? value.apiOrigin === apiBaseUrl : apiBaseUrl === '';
}

function forThisServer(value: (Profile & { retiredVersion?: string }) | { email: string; proof: string }): string {
  return JSON.stringify({ ...value, apiOrigin: apiBaseUrl });
}

async function readDeviceProof(email: string): Promise<string | null> {
  const stored = parseStored(await credentialStore.get(deviceKey));
  if (!issuedHere(stored) || stored.email !== email) return null;
  return typeof stored.proof === 'string' && stored.proof ? stored.proof : null;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Holds the token and sign-out work outside React state: the API client reads
 * the token on every request, and a 401 can end the session from anywhere.
 */
class AuthCore {
  private active: Login | null = null;
  private checking: { login: Login; result: Promise<void> } | null = null;
  private writingProfile: Promise<void> | null = null;
  private retirement: symbol | null = null;
  readonly api: ApiClient;
  private exit: { discardFor: WorkAccount | null; apiOrigin: string } | null = null;
  private ending = false;

  constructor(private readonly events: {
    ready: (profile: Profile) => void;
    ended: (reason: SignOutReason) => void;
    cleaning: () => void;
    cleanupFailed: () => void;
    clearPhone: ClearPhone;
    upgradeRequired: (required: boolean) => void;
  }) {
    this.api = new ApiClient({
      baseUrl: apiBaseUrl,
      appVersion,
      getToken: () => this.active?.token ?? null,
      onUnauthorized: () => {
        if (this.active) {
          void this.end(null);
        }
      },
      onUpgradeRequired: retired => this.requireUpdate(retired),
    });
  }

  begin(token: string, profile: Profile, retired = false): void {
    this.active = { token, profile };
    this.retirement = retired ? Symbol() : null;
    this.events.upgradeRequired(retired);
    this.events.ready(profile);
  }

  private async requireUpdate(retired: boolean): Promise<void> {
    this.events.upgradeRequired(true);
    const current = this.active;
    if (!retired || !current) return;
    // Ignore a successful profile check started before this refusal. Wait
    // for any older keystore write before marking the existing login.
    const refusal = Symbol();
    this.retirement = refusal;
    await this.writingProfile?.catch(() => undefined);
    if (this.ending || this.active !== current || this.retirement !== refusal) return;
    this.writingProfile = credentialStore.set(profileKey, forThisServer({ ...current.profile, retiredVersion: appVersion }));
    try {
      // A full keystore must not turn a refusal into a network retry.
      await this.writingProfile.catch(() => undefined);
    } finally {
      this.writingProfile = null;
    }
  }

  async refreshProfile(): Promise<void> {
    const current = this.active;
    if (!current || this.ending) return;
    const { expiresAt } = current.profile;
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) return this.end(null);
    if (this.checking?.login === current) return this.checking.result;
    const result = this.checkAccess(current);
    this.checking = { login: current, result };
    try {
      await result;
    } finally {
      if (this.checking?.login === current) this.checking = null;
    }
  }

  private async checkAccess(current: Login): Promise<void> {
    const retirement = this.retirement;
    const { user, tenant, expiresAt } = current.profile;
    const me = await retryShortLimit(async () => this.active === current && !this.ending ? getMe(this.api) : null);
    if (!me || this.active !== current || this.ending) return;
    // Team history and reports can be cached under the old permissions.
    // Lock those reads before showing any changes in access.
    if (!me.user.active || user.id !== me.user.id || user.role !== me.user.role || tenant.id !== me.tenant.id) {
      return this.end(null);
    }
    const fresh = profileSchema.parse({ user: me.user, tenant: me.tenant, expiresAt: me.expires_at ?? expiresAt });
    if (fresh.expiresAt && Date.parse(fresh.expiresAt) <= Date.now()) return this.end(null);
    if (this.writingProfile || retirement !== this.retirement) return;
    if (!retirement && JSON.stringify(fresh) === JSON.stringify(current.profile)) return;
    this.writingProfile = credentialStore.set(profileKey, forThisServer(fresh));
    try {
      await this.writingProfile;
      if (!this.ending && this.active === current && retirement === this.retirement) this.begin(current.token, fresh);
    } finally {
      this.writingProfile = null;
    }
  }

  signOut() {
    return this.end(this.active ? { userId: this.active.profile.user.id, apiOrigin: apiBaseUrl } : null);
  }

  async end(
    discardFor = this.exit?.discardFor ?? null,
    apiOrigin = discardFor?.apiOrigin ?? this.exit?.apiOrigin ?? apiBaseUrl,
  ): Promise<void> {
    if (this.ending) return;
    this.ending = true;
    this.exit = { discardFor, apiOrigin };
    // Start revocation with the old bearer, then reject any late replies.
    const revoke = discardFor && this.active
      ? revokeSession(this.api).then(() => true, error => error instanceof ApiError && error.status === 401)
      : null;
    this.active = null;
    this.events.cleaning();
    try {
      await this.writingProfile?.catch(() => undefined);
      // A restart must finish this exact exit, even after the token is gone.
      // Only an explicit confirmation can name an account to discard.
      const marker = JSON.stringify({ discardFor: discardFor?.userId ?? null, apiOrigin });
      try {
        await credentialStore.set(exitKey, marker);
      } catch {
        // Even a full keystore may still let us remove the old bearer.
        await credentialStore.remove(tokenKey);
        await credentialStore.set(exitKey, marker);
      }
      await credentialStore.remove(tokenKey);
      await credentialStore.remove(profileKey);
      await this.events.clearPhone(discardFor);
      await credentialStore.remove(exitKey);
      const confirmed = await revoke;
      this.exit = null;
      this.retirement = null;
      this.events.upgradeRequired(false);
      const reason = apiOrigin === apiBaseUrl ? 'expired' : 'serverChanged';
      this.events.ended(!discardFor ? reason : confirmed ? 'signedOut' : 'unconfirmed');
    } catch {
      this.events.cleanupFailed();
    } finally {
      this.ending = false;
    }
  }
}

type SessionProps = {
  children: ReactNode;
  clearPhone: ClearPhone;
  bindWork: (previousOrigin: string) => Promise<void>;
  otherServerWork: (origin: string) => Promise<boolean>;
};

export function SessionProvider({ children, clearPhone, bindWork, otherServerWork }: SessionProps) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [core] = useState(
    () => new AuthCore({
      clearPhone,
      cleaning: () => setState({ status: 'cleaningUp' }),
      cleanupFailed: () => setState({ status: 'cleanupFailed' }),
      ready: profile => setState({ status: 'signedIn', ...profile }),
      ended: reason => setState({ status: 'signedOut', reason }),
      upgradeRequired: setUpgradeRequired,
    }),
  );
  const api = core.api;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [storedToken, storedProfile, exit] = await Promise.all([
        credentialStore.get(tokenKey), credentialStore.get(profileKey), credentialStore.get(exitKey),
      ]);
      if (cancelled) return;
      const record = parseStored(storedProfile);
      const previous = issuer.safeParse(record);
      const pending = interruptedExit.safeParse(parseStored(exit));
      // A prior build may have left only its cleanup marker. Bind old work
      // before any sign-out can remove the last record of that server.
      const apiOrigin = (pending.success && pending.data.apiOrigin) || (previous.success && previous.data.apiOrigin) || apiBaseUrl;
      await bindWork(apiOrigin);
      if (cancelled) return;
      if (exit !== null) {
        const userId = pending.success && pending.data.discardFor;
        return core.end(userId ? { userId, apiOrigin } : null, apiOrigin);
      }
      if (!storedToken) {
        const elsewhere = await otherServerWork(apiBaseUrl);
        if (!cancelled) setState({ status: 'signedOut', reason: elsewhere ? 'serverChanged' : null });
        return;
      }
      const profile = profileSchema.safeParse(record);
      if (!issuedHere(record) || !profile.success || (profile.data.expiresAt && Date.parse(profile.data.expiresAt) <= Date.now())) {
        return core.end(null, apiOrigin);
      }
      core.begin(storedToken, profile.data, record.retiredVersion === appVersion);
    })().catch(() => {
      if (!cancelled) setState({ status: 'restoreFailed' });
    });
    return () => {
      cancelled = true;
    };
  }, [core, attempt, bindWork, otherServerWork]);

  const retryStorage = useCallback(async () => {
    if (state.status === 'cleanupFailed') return core.end();
    if (state.status === 'restoreFailed') {
      setState({ status: 'loading' });
      setAttempt(value => value + 1);
    }
  }, [core, state.status]);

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
      await credentialStore.set(profileKey, forThisServer(profile));
      if (result.device_proof) {
        await credentialStore.set(deviceKey, forThisServer({ email: address, proof: result.device_proof }));
      }
      await credentialStore.set(tokenKey, result.token);
      core.begin(result.token, profile);
    },
    [api, core],
  );

  const signOut = useCallback(() => core.signOut(), [core]);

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


  const value = useMemo(
    () => ({ state, api, upgradeRequired, requestCode, verifyCode, signOut, refreshProfile, retryStorage }),
    [state, api, upgradeRequired, requestCode, verifyCode, signOut, refreshProfile, retryStorage],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
