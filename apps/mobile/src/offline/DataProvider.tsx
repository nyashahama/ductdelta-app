import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import * as SplashScreen from 'expo-splash-screen';
import { SQLiteProvider, useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';

import type { ApiClient } from '@/api/client';
import { createUpload } from '@/api/endpoints';
import { SyncResponseSchema } from '@/api/schemas';
import { useSession } from '@/auth/session';
import { EmptyState, Screen } from '@/ui';

import { Cache, cacheOwnerKey } from './cache';
import { deleteUnusedCaptures } from './captures';
import { LocalStore, migrate, wipeTenantData } from './database';
import { deleteFiles, pendingFiles, uploadFile } from './files';
import { onlineNow, subscribeNetwork, watchNetwork } from './network';
import { Outbox, type OutboxRow } from './outbox';
import { deletePageImages } from './pageImages';
import { saveReceipt } from './receipts';
import { SyncEngine, type SyncSnapshot, type SyncTransport } from './sync';

type Data = { store: LocalStore; outbox: Outbox; cache: Cache; engine: SyncEngine };

const DataContext = createContext<Data | null>(null);

export function useData(): Data {
  const value = useContext(DataContext);
  if (!value) {
    throw new Error('useData must be used inside DataProvider');
  }
  return value;
}

export function useSyncState(): SyncSnapshot {
  const { engine } = useData();
  return useSyncExternalStore(
    (listener) => engine.subscribe(listener),
    () => engine.snapshot(),
    () => engine.snapshot(),
  );
}

async function initialize(db: SQLiteDatabase): Promise<void> {
  try {
    await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    await migrate(db);
    await deleteUnusedCaptures(new LocalStore(db), pendingFiles());
  } catch (error) {
    // SQLiteProvider only takes ownership after onInit succeeds.
    await db.closeAsync().catch(() => undefined);
    throw error;
  }
}

function transport(api: ApiClient): SyncTransport {
  return {
    createUpload: (body) => createUpload(api, body),
    put: (attachment, slot, signal) => uploadFile(attachment.local_uri, slot.put_url, slot.required_headers, signal),
    sync: async (mutations) => (await api.post('/v1/sync', { mutations }, SyncResponseSchema, { timeoutMs: 30_000 })).results,
  };
}

/** Refreshes the screens a replayed mutation affects. */
export function invalidateFor(client: QueryClient, row: Pick<OutboxRow, 'path' | 'resource_id'>, receipt?: unknown): void {
  const [, , resource, id, action] = row.path.split('/');
  const keys: unknown[][] = [];
  if (action === 'abandon' || action === 'cancel' || action === 'close') keys.push(['repair-index']);
  switch (resource) {
    case 'jobs':
      keys.push(['jobs'], ['job', id ?? row.resource_id], ['site-drafts'], ['job-search'], ['saved-visits']);
      break;
    case 'sessions': {
      const session = id ?? row.resource_id;
      keys.push(['session', session]);
      // A replay can contain many answers to one visit. The receipt updates
      // its cached job. Never refetch the entire workday for each answer.
      if (action === 'events' || action === 'conclusion') break;
      const job = receipt && typeof receipt === 'object' && 'job_id' in receipt && typeof receipt.job_id === 'string'
        ? receipt.job_id : client.getQueryData<{ job_id: string }>(['session', session])?.job_id;
      if (job) keys.push(['job', job]);
      keys.push(['jobs'], ['job-search'], ['saved-visits']);
      break;
    }
    case 'assets':
      keys.push(['assets']);
      if (id) keys.push(['asset', id]);
      break;
    case 'sites':
      keys.push(['sites']);
      break;
    case 'fix-records':
      keys.push(['fix-record', id ?? row.resource_id]);
      break;
  }
  for (const queryKey of keys) {
    void client.invalidateQueries({ queryKey });
  }
}

async function clearPhone(store: LocalStore, discardFor: string | null) {
  const { files, pages } = await wipeTenantData(store, discardFor);
  deleteFiles(files);
  deletePageImages(pages);
}

function DataLayer({ children, onFailure }: { children: ReactNode; onFailure: () => void }) {
  const db = useSQLiteContext();
  const queryClient = useQueryClient();
  const { api, onSignOut, state, refreshProfile } = useSession();
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const userId = state.status === 'signedIn' ? state.user.id : null;
  const store = useMemo(() => new LocalStore(db), [db]);

  const data = useMemo<Data>(() => {
    const outbox = new Outbox(store, userId);
    const cache = new Cache(store, userId);
    const engine = new SyncEngine({
      outbox,
      transport: transport(api),
      isOnline: onlineNow,
      saveResult: userId ? (db, row, result) => saveReceipt(queryClient, userId, db, row, result) : undefined,
      onApplied: (row, result) => invalidateFor(queryClient, row, result.body),
      onRejected: (row) => invalidateFor(queryClient, row),
      onFilesReleased: deleteFiles,
    });
    return { store, outbox, cache, engine };
  }, [store, userId, api, queryClient]);

  // Leaving on purpose clears this phone for the next person. An expired
  // session keeps unsent work so the same person can send it after signing in.
  useEffect(
    () =>
      onSignOut(async (reason) => {
        data.engine.pause();
        queryClient.clear();
        await clearPhone(data.store, reason === 'signedOut' ? userId : null);
        await data.engine.refreshCounts();
        setReadyFor(null);
      }),
    [onSignOut, queryClient, data, userId],
  );

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      const owner = await data.cache.getMeta<string>(cacheOwnerKey);
      if (cancelled) return;
      if (owner && owner !== userId) {
        await clearPhone(data.store, null);
      }
      if (cancelled) return;
      await data.cache.putMeta(cacheOwnerKey, userId);
      await data.outbox.recover();
      await data.engine.refreshCounts();
      if (!cancelled) {
        data.engine.unblock();
        setReadyFor(userId);
        void data.engine.trigger('start');
      }
    })().catch(() => {
      if (!cancelled) onFailure();
    });
    return () => {
      cancelled = true;
      data.engine.pause();
    };
  }, [userId, data, onFailure]);

  useEffect(() => {
    watchNetwork();
    if (!userId || readyFor !== userId) return;
    // A temporary network failure leaves the last verified expiry in force.
    const checkAccess = () => void refreshProfile().catch(() => undefined);
    if (onlineNow()) checkAccess();
    const unsubscribe = subscribeNetwork((online) => {
      if (online) {
        checkAccess();
        void data.engine.trigger('online');
      } else {
        void data.engine.refreshCounts();
      }
    });
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        checkAccess();
        void data.engine.trigger('foreground');
      }
    });
    return () => {
      unsubscribe();
      appState.remove();
    };
  }, [data, readyFor, userId, refreshProfile]);

  const gated = userId !== null && readyFor !== userId;
  return <DataContext.Provider value={data}>{gated ? null : children}</DataContext.Provider>;
}

export function DataProvider({ children }: { children: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const onFailure = useCallback(() => {
    // The provider can report an open error during render.
    queueMicrotask(() => setFailed(true));
  }, []);
  useEffect(() => {
    // The navigator that normally dismisses the splash cannot mount yet.
    if (failed) void SplashScreen.hideAsync().catch(() => undefined);
  }, [failed]);
  if (failed) {
    return (
      <Screen>
        <EmptyState icon="database-alert-outline" title="Couldn’t open saved work"
          message="Check the free space on this phone, then try again. Keep the app installed to protect unsent work."
          actionLabel="Try again" onAction={() => setFailed(false)} />
      </Screen>
    );
  }
  return (
    <SQLiteProvider databaseName="ductdelta.db" onInit={initialize} onError={onFailure}>
      <DataLayer onFailure={onFailure}>{children}</DataLayer>
    </SQLiteProvider>
  );
}
