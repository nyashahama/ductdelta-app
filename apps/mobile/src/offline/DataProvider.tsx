import { focusManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import * as SplashScreen from 'expo-splash-screen';
import { SQLiteProvider, useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { SQLiteStorage } from 'expo-sqlite/kv-store';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';

import type { ApiClient } from '@/api/client';
import { createUpload } from '@/api/endpoints';
import { SyncResponseSchema } from '@/api/schemas';
import { SessionProvider, useSession, type WorkAccount } from '@/auth/session';
import { commonText, syncText } from '@/messages';
import { EmptyState, Screen } from '@/ui';
import { LaunchScreen } from '@/ui/LaunchScreen';

import { browserRemovals } from './browserRemovals';
import { Cache, cacheOwnerKey } from './cache';
import { deleteUnusedCaptures } from './captures';
import { bindLegacyWork, hasWorkOnAnotherServer, LocalStore, migrate, wipeTenantData } from './database';
import { captureFiles, deleteFiles, uploadFile } from './files';
import { onlineNow, refreshNetwork, subscribeNetwork, watchNetwork } from './network';
import { Outbox, type OutboxRow } from './outbox';
import { deletePageImages, reconcilePageImages } from './pageImages';
import { saveReceipt } from './receipts';
import { RefusalLog } from './refusalLog';
import { SyncEngine, type SyncSnapshot, type SyncTransport } from './sync';

type Data = { store: LocalStore; outbox: Outbox; cache: Cache; engine: SyncEngine };

const DataContext = createContext<Data | null>(null);
const removalDb = new SQLiteStorage('ductdelta-refusals.db');
const pendingRemovals = Platform.OS === 'web' ? browserRemovals(removalDb) : removalDb;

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
    const store = new LocalStore(db);
    await deleteUnusedCaptures(store, captureFiles());
    await reconcilePageImages(store);
  } catch (error) {
    // SQLiteProvider only takes ownership after onInit succeeds.
    await db.closeAsync().catch(() => undefined);
    throw error;
  }
}

function transport(api: ApiClient): SyncTransport {
  return {
    createUpload: (body, signal) => createUpload(api, body, { signal }),
    put: (attachment, slot, signal) => uploadFile(attachment.local_uri, slot.put_url, slot.required_headers, signal),
    sync: async (mutations, signal) => (await api.post('/v1/sync', { mutations }, SyncResponseSchema, { signal, timeoutMs: 30_000 })).results,
  };
}

type Change = { row: Pick<OutboxRow, 'path' | 'resource_id'>; receipt?: unknown };

function affectedQueries(client: QueryClient, { row, receipt }: Change): string[][] {
  const [, , resource, id, action] = row.path.split('/');
  const keys: string[][] = [];
  if (resource === 'jobs' || resource === 'sessions' || resource === 'assets' || resource === 'sites') keys.push(['drafts']);
  if (action === 'close' || resource === 'fix-records') keys.push(['saved-reports']);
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
  return keys;
}

/** Starting a new fetch cancels the previous one. Refresh each affected
 * query once, after all available receipts have reached the local cache. */
export function invalidateFor(client: QueryClient, changes: Change[]): void {
  const queries = new Map<string, string[]>();
  for (const change of changes) {
    for (const key of affectedQueries(client, change)) queries.set(JSON.stringify(key), key);
  }
  for (const queryKey of queries.values()) void client.invalidateQueries({ queryKey });
}

async function clearPhone(store: LocalStore, discardFor: WorkAccount | null) {
  const { files, pages } = await wipeTenantData(store, discardFor?.userId ?? null, discardFor?.apiOrigin);
  deleteFiles(files);
  deletePageImages(pages);
  await deleteUnusedCaptures(store, captureFiles());
}

type LayerProps = { children: ReactNode; onFailure: () => void; refusals: RefusalLog };

// The account opens only after SQLite can finish an interrupted sign-out.
function Accounts({ children, onFailure, onOpen, refusals }: LayerProps & { onOpen: () => void }) {
  useLayoutEffect(onOpen, [onOpen]);
  const db = useSQLiteContext();
  const store = useMemo(() => new LocalStore(db), [db]);
  const queryClient = useQueryClient();
  const bindWork = useCallback((origin: string) => bindLegacyWork(store, origin), [store]);
  const otherServerWork = useCallback((origin: string) => hasWorkOnAnotherServer(store, origin), [store]);
  const clear = useCallback(async (discardFor: WorkAccount | null) => {
    queryClient.clear();
    await clearPhone(store, discardFor);
  }, [queryClient, store]);

  return (
    <SessionProvider clearPhone={clear} bindWork={bindWork} otherServerWork={otherServerWork}>
      <DataLayer store={store} onFailure={onFailure} refusals={refusals}>{children}</DataLayer>
    </SessionProvider>
  );
}

function DataLayer({ children, onFailure, refusals, store }: LayerProps & { store: LocalStore }) {
  const queryClient = useQueryClient();
  const { api, state, refreshProfile, upgradeRequired } = useSession();
  // A new sign-in by the same person must also wait for queue recovery.
  const [readyFor, setReadyFor] = useState<Outbox | null>(null);
  const userId = state.status === 'signedIn' ? state.user.id : null;

  const data = useMemo<Data>(() => {
    const outbox = new Outbox(store, userId);
    const cache = new Cache(store, userId, refusals);
    const changes: Change[] = [];
    const engine = new SyncEngine({
      outbox,
      transport: transport(api),
      isOnline: onlineNow,
      saveResult: userId ? (db, row, result) => saveReceipt(queryClient, userId, db, row, result) : undefined,
      onApplied: (row, result) => changes.push({ row, receipt: result.body }),
      onRejected: (row) => changes.push({ row }),
      onBatchEnd: () => invalidateFor(queryClient, changes.splice(0)),
      onDraftRestored: () => {
        void queryClient.invalidateQueries({ queryKey: ['repair-index', userId] });
        void queryClient.invalidateQueries({ queryKey: ['drafts', userId] });
        void queryClient.invalidateQueries({ queryKey: ['repair-draft', userId] });
      },
      onFilesReleased: deleteFiles,
    });
    return { store, outbox, cache, engine };
  }, [store, userId, api, queryClient, refusals]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      deletePageImages(await refusals.recover(data.store));
      if (cancelled) return;
      const owner = await data.cache.getMeta<string>(cacheOwnerKey);
      if (cancelled) return;
      if (owner && owner !== userId) {
        await clearPhone(data.store, null);
      }
      if (cancelled) return;
      await data.cache.putMeta(cacheOwnerKey, userId);
      await data.outbox.recover();
      const ready = await data.engine.refreshCounts();
      if (cancelled) return;
      if (ready) setReadyFor(data.outbox);
      else onFailure();
    })().catch(() => {
      if (!cancelled) onFailure();
    });
    return () => {
      cancelled = true;
    };
  }, [userId, data, onFailure, refusals]);

  useEffect(() => {
    if (!userId || readyFor !== data.outbox) return;
    if (upgradeRequired) {
      data.engine.pause();
      return;
    }
    data.engine.unblock();
    void data.engine.trigger('start');
    return () => data.engine.pause();
  }, [data, readyFor, userId, upgradeRequired]);

  useEffect(() => {
    watchNetwork();
    if (!userId || readyFor !== data.outbox) return;
    // A temporary network failure leaves the last verified expiry in force.
    const checkAccess = () => void refreshProfile().catch(() => undefined);
    if (onlineNow()) checkAccess();
    const stopFocus = focusManager.subscribe(focused => {
      if (!focused || !onlineNow()) return;
      // Focus normally joins an in-flight read. Its response can predate
      // a reassignment or another editor's save while the app was away.
      void queryClient.refetchQueries({
        type: 'active', fetchStatus: 'fetching',
        predicate: ({ queryKey, state }) => !!state.data && (
          (queryKey.length === 2 && (queryKey[0] === 'jobs' || queryKey[0] === 'fix-record')) ||
          (queryKey[0] === 'follow-up' && queryKey[2] === userId)
        ),
      });
    });
    const unsubscribe = subscribeNetwork((online) => {
      if (online) {
        checkAccess();
        void data.engine.trigger('online');
      } else {
        // Reconnect normally joins an unfinished read. An interrupted refresh
        // could then restore a saved copy instead of checking the live record.
        // Keep the visible data. A first load still needs its offline fallback.
        void queryClient.cancelQueries({
          type: 'active', fetchStatus: 'fetching',
          predicate: ({ queryKey, state }) => !!state.data && queryKey.length === 2 && (
            queryKey[0] === 'job' || queryKey[0] === 'asset' || queryKey[0] === 'session' || queryKey[0] === 'fix-record'
          ),
        });
        data.engine.connectionLost();
        void data.engine.refreshCounts();
      }
    });
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        if (!onlineNow()) void refreshNetwork();
        checkAccess();
        void data.engine.trigger('foreground');
      }
    });
    return () => {
      unsubscribe();
      stopFocus();
      appState.remove();
    };
  }, [data, readyFor, userId, refreshProfile, queryClient]);

  const gated = userId !== null && readyFor !== data.outbox;
  return <DataContext.Provider value={data}>{gated ? <LaunchScreen /> : children}</DataContext.Provider>;
}

export function DataProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [storage, setStorage] = useState<'opening' | 'ready' | 'failed'>('opening');
  const onOpen = useCallback(() => setStorage('ready'), []);
  const onFailure = useCallback(() => {
    // The provider can report an open error during render.
    queueMicrotask(() => setStorage('failed'));
  }, []);
  const refusals = useMemo(() => new RefusalLog(pendingRemovals, () => {
    client.clear();
    onFailure();
  }), [client, onFailure]);
  useEffect(() => {
    // The navigator that normally dismisses the splash cannot mount yet.
    if (storage === 'failed') void SplashScreen.hideAsync().catch(() => undefined);
  }, [storage]);
  if (storage === 'failed') {
    return (
      <Screen>
        <EmptyState icon="database-alert-outline" title={syncText.openFailed}
          message={Platform.OS === 'web'
            ? syncText.allowBrowserStorage
            : syncText.keepApp}
          actionLabel={commonText.tryAgain} onAction={() => setStorage('opening')} />
      </Screen>
    );
  }
  return (
    <>
      {/* SQLiteProvider has no children until its migrations finish. */}
      {storage === 'opening' ? <LaunchScreen /> : null}
      <SQLiteProvider databaseName="ductdelta.db" onInit={initialize} onError={onFailure}>
        <Accounts onFailure={onFailure} onOpen={onOpen} refusals={refusals}>{children}</Accounts>
      </SQLiteProvider>
    </>
  );
}
