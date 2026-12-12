import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ApiClient } from '@/api/client';
import { ApiError } from '@/api/errors';
import { getSession } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { AbandonReason, ProgressStage, Session, SessionEvent, SessionWithEvents, TechEventInput } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { useSubmit } from '@/features/jobs/useSubmit';
import { useAppActive } from '@/offline/appState';
import type { Cache, Cached } from '@/offline/cache';
import { useLastVisit, useOpeningCopy } from '@/offline/useOpeningCopy';
import { readVisit } from '@/offline/visitRead';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import type { AttachmentInput, OutboxRow } from '@/offline/outbox';
import type { MutationOutcome } from '@/offline/sync';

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
    if (signal.aborted) return;
    void queryClient.invalidateQueries({ queryKey: key });
  }
}

/** The session and its events, from the server or the saved copy. */
export function useSessionQuery(id: string | undefined) {
  const api = useApi();
  const { cache } = useData();
  const queryKey: SessionKey = ['session', id ?? ''];
  const query = useQuery({
    queryKey,
    enabled: !!id,
    refetchOnReconnect: 'always',
    queryFn: ({ client, signal }) =>
      readVisit<SessionWithEvents>(cache, client, ['session', id!], () => getSession(api, id!, signal), signal),
    // Events only append: keep any the stream delivered that a fetch missed.
    structuralSharing: (old: unknown, next: unknown) => {
      const previous = old as SessionData | undefined;
      const fresh = next as SessionData;
      return previous && fresh && previous.id === fresh.id ? { ...fresh, events: mergeEvents(fresh.events, previous.events) } : fresh;
    },
  });
  const opening = useOpeningCopy(queryKey, query, () => cache.get<SessionWithEvents>('cached_sessions', id!), !!id);
  const last = useLastVisit(query);
  return { ...query, data: last ?? opening, opening: !!opening };
}

/** A workday refresh may advance the step before this phone receives its
 * instructions. A streamed card may also arrive before either summary. */
export function useMissingStep(visit: ReturnType<typeof useSessionQuery>, summary: Session | null | undefined) {
  const { data, refetch, opening } = visit;
  const online = useOnline();
  const required = data && summary?.id === data.id && summary.job_id === data.job_id &&
    data.status !== 'closed' && data.status !== 'abandoned' && summary.status !== 'closed' && summary.status !== 'abandoned'
    ? Math.max(summary.step_count ?? 0, data.step_count ?? 0) : 0;
  const missing = useMemo(() => {
    if (!data || required < 1) return false;
    // A waiting visit has no question to withdraw. It must keep listening
    // from the last saved event, even if the job already counts the answer.
    const view = deriveSession(data.events, data.status);
    return !view.pending && (view.card?.step_number ?? 0) < required;
  }, [data, required]);

  // A recently loaded session normally gets no new request for 20 s.
  // Share any request already running. Reconnect handles offline copies.
  const refresh = missing && !opening && online ? data?.id : undefined;
  useEffect(() => {
    if (refresh) void refetch({ cancelRefetch: false });
  }, [refresh, required, refetch]);
  return missing;
}

// Day and the open visit both need a card that arrives after the last
// snapshot. Only the visible screen listens, and only while an answer is due.
export function usePendingStep(id: string, pending: boolean) {
  const api = useApi();
  const { cache } = useData();
  const queryClient = useQueryClient();
  const online = useOnline();
  const focused = useIsFocused();
  const foreground = useAppActive();
  const key = useMemo<SessionKey>(() => ['session', id], [id]);
  const [streamStatus, setStreamStatus] = useState<Exclude<StreamStatus, 'idle'>>('connecting');
  const [progress, setProgress] = useState<ProgressStep[]>([]);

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

  const wantStream = focused && foreground && online && pending;
  useEffect(() => {
    if (!wantStream) {
      return;
    }
    const controller = new AbortController();
    void streamLoop({ api, queryClient, key, signal: controller.signal, onStatus: setStreamStatus, onFrame });
    return () => controller.abort();
  }, [wantStream, api, queryClient, key, onFrame]);

  return { progress, stream: wantStream ? streamStatus : ('idle' as const) };
}

/**
 * A session as the step screen sees it: the server's events, cards from the
 * live stream, and answers still waiting in the outbox, folded together.
 */
export function useSessionLive(id: string, { detached, rows, query }: {
  detached: boolean; rows: OutboxRow[]; query: ReturnType<typeof useSessionQuery>;
}) {
  const { engine } = useData();
  const submit = useSubmit();
  const serverEvents = query.data?.events;
  const queued = useMemo(() => queuedEvents(rows, id, serverEvents ?? []), [rows, id, serverEvents]);
  const view = useMemo(() => (query.data ? deriveSession([...query.data.events, ...queued], query.data.status) : null), [query.data, queued]);
  const { progress, stream } = usePendingStep(id, !query.opening && !detached && !!view?.pending);

  const send = useCallback(
    async (event: TechEventInput, attachments: AttachmentInput[] = []): Promise<MutationOutcome> => {
      const evidence = event.kind === 'note' ||
        (event.kind === 'photo' && !event.payload.for_card_seq) ||
        (event.kind === 'feedback' && !event.payload.request_alternative);
      return engine.submit({
        id: event.id,
        resourceId: id,
        method: 'POST',
        path: `/v1/sessions/${id}/events`,
        body: { ...event, client_created_at: new Date().toISOString() },
        attachments,
      }, evidence ? 'local' : 'server');
    },
    [engine, id],
  );

  const decide = useCallback(
    (decision: 'accept' | 'reject', cardSeq: number, reason?: string) => {
      const eventId = uuidv7();
      // A quick acceptance unlocks the server draft. A late reply must not
      // interrupt work on the report based on the locally accepted cause.
      return submit({
        id: eventId,
        resourceId: id,
        method: 'POST',
        path: `/v1/sessions/${id}/conclusion`,
        body: { event_id: eventId, decision, card_seq: cardSeq, ...(reason ? { reason } : {}) },
      }, { replyWithinMs: 1500 });
    },
    [submit, id],
  );

  const abandon = useCallback(
    (reason: AbandonReason, note?: string) => {
      const eventId = uuidv7();
      return submit({
        id: eventId,
        resourceId: id,
        method: 'POST',
        path: `/v1/sessions/${id}/abandon`,
        body: note ? { event_id: eventId, reason, note } : { event_id: eventId, reason },
      });
    },
    [submit, id],
  );

  return {
    query,
    view,
    queued,
    jobId: query.data?.job_id ?? null,
    progress: view?.pending ? progress : [],
    stream,
    send,
    decide,
    abandon,
  };
}
