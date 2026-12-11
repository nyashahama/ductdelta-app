import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ApiClient } from '@/api/client';
import { ApiError } from '@/api/errors';
import { getSession } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import { SessionPositionSchema, type AbandonReason, type ProgressStage, type SessionEvent, type SessionWithEvents, type TechEventInput } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useAppActive } from '@/offline/appState';
import { cachedRead, type Cache, type Cached } from '@/offline/cache';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import type { AttachmentInput } from '@/offline/outbox';
import type { MutationOutcome } from '@/offline/sync';
import { useOutbox } from '@/offline/useOutbox';

import { cardEvent, errorEvent, mergeEvents, queuedEvents } from './events';
import { deriveSession } from './model';
import { followStream, type StreamFrame } from './stream';

export type ProgressStep = { stage: ProgressStage; detail?: string; at: number };
export type StreamStatus = 'idle' | 'connecting' | 'open' | 'reconnecting';

type SessionData = Cached<SessionWithEvents>;
type SessionKey = readonly ['session', string];

/** design/17-mobile.md §5: back off 1, 2, 4, 8, then every 15 s. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(15_000, 1000 * 2 ** Math.max(0, attempt - 1));
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function saveEvents(queryClient: QueryClient, cache: Cache, key: SessionKey, events: SessionEvent[]): void {
  if (events.length === 0) {
    return;
  }
  const next = queryClient.setQueryData<SessionData>(key, (old) => (old ? { ...old, events: mergeEvents(old.events, events) } : old));
  if (next) {
    const { _offline, ...plain } = next;
    void cache.put('cached_sessions', key[1], plain).catch(() => undefined);
  }
}

type LoopDeps = {
  api: ApiClient;
  queryClient: QueryClient;
  key: SessionKey;
  signal: AbortSignal;
  onStatus: (status: Exclude<StreamStatus, 'idle'>) => void;
  onFrame: (frame: StreamFrame) => void;
};

/** Keeps a stream open until `signal` aborts, reconnecting with backoff. */
async function streamLoop({ api, queryClient, key, signal, onStatus, onFrame }: LoopDeps): Promise<void> {
  let attempt = 0;
  while (!signal.aborted) {
    onStatus(attempt === 0 ? 'connecting' : 'reconnecting');
    try {
      const events = queryClient.getQueryData<SessionData>(key)?.events ?? [];
      const lastSeq = events.reduce((max, e) => Math.max(max, e.seq), 0);
      await followStream(api, key[1], {
        signal,
        lastEventId: lastSeq || null,
        onOpen: () => {
          attempt = 0;
          onStatus('open');
        },
        onFrame,
      });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      // 401, 404 and 426 will not fix themselves; the screen explains them.
      if (error instanceof ApiError && error.status < 500 && error.status !== 408 && error.status !== 429) {
        return;
      }
    }
    if (signal.aborted) {
      return;
    }
    attempt += 1;
    onStatus('reconnecting');
    await sleep(reconnectDelayMs(attempt), signal);
    void queryClient.invalidateQueries({ queryKey: key });
  }
}

/** The session and its events, from the server or the saved copy. */
export function useSessionQuery(id: string | undefined) {
  const api = useApi();
  const { cache } = useData();
  return useQuery({
    queryKey: ['session', id ?? ''] as SessionKey,
    enabled: !!id,
    queryFn: () =>
      cachedRead<SessionWithEvents>(
        () => getSession(api, id!),
        () => cache.get<SessionWithEvents>('cached_sessions', id!),
        (session) => cache.put('cached_sessions', session.id, session),
      ),
    // Events only append: keep any the stream delivered that a fetch missed.
    structuralSharing: (old: unknown, next: unknown) => {
      const previous = old as SessionData | undefined;
      const fresh = next as SessionData;
      return previous && fresh && previous.id === fresh.id ? { ...fresh, events: mergeEvents(fresh.events, previous.events) } : fresh;
    },
  });
}

/**
 * A session as the step screen sees it: the server's events, cards from the
 * live stream, and answers still waiting in the outbox, folded together.
 */
export function useSessionLive(id: string, { detached = false }: { detached?: boolean } = {}) {
  const api = useApi();
  const { cache, engine } = useData();
  const queryClient = useQueryClient();
  const online = useOnline();
  const focused = useIsFocused();
  const foreground = useAppActive();
  const rows = useOutbox();
  const key = useMemo<SessionKey>(() => ['session', id], [id]);
  const [streamStatus, setStreamStatus] = useState<Exclude<StreamStatus, 'idle'>>('connecting');
  const [progress, setProgress] = useState<ProgressStep[]>([]);

  const query = useSessionQuery(id);

  const serverEvents = query.data?.events;
  const queued = useMemo(() => queuedEvents(rows, id, serverEvents ?? []), [rows, id, serverEvents]);
  const view = useMemo(() => (query.data ? deriveSession([...query.data.events, ...queued], query.data.status) : null), [query.data, queued]);

  const learn = useCallback((events: SessionEvent[]) => saveEvents(queryClient, cache, key, events), [queryClient, cache, key]);

  const onFrame = useCallback(
    (frame: StreamFrame) => {
      switch (frame.type) {
        case 'card':
          learn([cardEvent(frame.card)]);
          setProgress([]);
          break;
        case 'error':
          learn([errorEvent(frame.seq, frame.code, frame.message)]);
          setProgress([]);
          break;
        case 'progress':
          setProgress((steps) => [...steps.filter((s) => s.stage !== frame.stage), { stage: frame.stage, detail: frame.detail, at: Date.now() }]);
          break;
        default:
          break;
      }
    },
    [learn],
  );

  const wantStream = focused && foreground && online && !detached && !!view?.pending;
  useEffect(() => {
    if (!wantStream) {
      return;
    }
    const controller = new AbortController();
    void streamLoop({ api, queryClient, key, signal: controller.signal, onStatus: setStreamStatus, onFrame });
    return () => controller.abort();
  }, [wantStream, api, queryClient, key, onFrame]);

  /** Folds a SessionPosition response into the cached session. */
  const absorb = useCallback(
    (body: unknown) => {
      const position = SessionPositionSchema.safeParse(body);
      if (!position.success) {
        void queryClient.invalidateQueries({ queryKey: key });
        return;
      }
      const { event, card, session } = position.data;
      learn([event, card ? cardEvent(card) : undefined].filter((e): e is SessionEvent => !!e));
      queryClient.setQueryData<SessionData>(key, (old) => (old ? { ...old, status: session.status, step_count: session.step_count } : old));
    },
    [learn, queryClient, key],
  );

  const send = useCallback(
    async (event: TechEventInput, attachments: AttachmentInput[] = []): Promise<MutationOutcome> => {
      const outcome = await engine.submit({
        id: event.id,
        resourceId: id,
        method: 'POST',
        path: `/v1/sessions/${id}/events`,
        body: { ...event, client_created_at: new Date().toISOString() },
        attachments,
      });
      if (outcome.state === 'applied') {
        absorb(outcome.body);
      }
      return outcome;
    },
    [engine, id, absorb],
  );

  const decide = useCallback(
    async (decision: 'accept' | 'reject', reason?: string): Promise<MutationOutcome> => {
      const eventId = uuidv7();
      const outcome = await engine.submit({
        id: eventId,
        resourceId: id,
        method: 'POST',
        path: `/v1/sessions/${id}/conclusion`,
        body: reason ? { event_id: eventId, decision, reason } : { event_id: eventId, decision },
      });
      if (outcome.state === 'applied') {
        absorb(outcome.body);
      }
      return outcome;
    },
    [engine, id, absorb],
  );

  const abandon = useCallback(
    async (reason: AbandonReason, note?: string): Promise<MutationOutcome> => {
      const eventId = uuidv7();
      const outcome = await engine.submit({
        id: eventId,
        resourceId: id,
        method: 'POST',
        path: `/v1/sessions/${id}/abandon`,
        body: note ? { event_id: eventId, reason, note } : { event_id: eventId, reason },
      });
      if (outcome.state === 'applied') {
        void queryClient.invalidateQueries({ queryKey: key });
        void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      }
      return outcome;
    },
    [engine, id, queryClient, key],
  );

  const retry = useCallback(() => send({ id: uuidv7(), kind: 'resumed', payload: { v: 1 } }), [send]);

  return {
    query,
    view,
    jobId: query.data?.job_id ?? null,
    queuedCount: queued.length,
    progress: view?.pending ? progress : [],
    stream: wantStream ? streamStatus : ('idle' as const),
    send,
    decide,
    abandon,
    retry,
  };
}
