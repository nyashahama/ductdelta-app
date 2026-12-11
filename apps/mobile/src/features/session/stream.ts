import type { ApiClient } from '@/api/client';
import { NetworkError } from '@/api/errors';
import { StoredStepCardSchema, StreamErrorSchema, StreamProgressSchema, StreamSupersededSchema, type ProgressStage, type StoredStepCard } from '@/api/schemas';

import { SseParser, type SseMessage } from './sse';

export type StreamFrame =
  | { type: 'card'; card: StoredStepCard }
  | { type: 'progress'; stage: ProgressStage; detail?: string }
  | { type: 'superseded'; seq: number; forSeq: number }
  | { type: 'error'; seq: number; code: string; message: string; retryable: boolean }
  | { type: 'heartbeat' };

/** The server sends a heartbeat every 15 s; three missed means the line is dead. */
export const watchdogMs = 45_000;

export function parseFrame(message: SseMessage): StreamFrame | null {
  let data: unknown;
  try {
    data = JSON.parse(message.data);
  } catch {
    return null;
  }
  const seq = Number(message.id);
  switch (message.event) {
    case 'card': {
      const card = StoredStepCardSchema.safeParse(data);
      return card.success ? { type: 'card', card: card.data } : null;
    }
    case 'progress': {
      const progress = StreamProgressSchema.safeParse(data);
      return progress.success ? { type: 'progress', stage: progress.data.stage, detail: progress.data.detail } : null;
    }
    case 'superseded': {
      const superseded = StreamSupersededSchema.safeParse(data);
      return superseded.success && seq > 0 ? { type: 'superseded', seq, forSeq: superseded.data.for_seq } : null;
    }
    case 'error': {
      const error = StreamErrorSchema.safeParse(data);
      return error.success && seq > 0 ? { type: 'error', seq, ...error.data } : null;
    }
    case 'heartbeat':
      return { type: 'heartbeat' };
    default:
      return null;
  }
}

type FollowOptions = {
  signal: AbortSignal;
  lastEventId: number | null;
  onOpen: () => void;
  onFrame: (frame: StreamFrame) => void;
  watchdogMs?: number;
};

/**
 * Reads one connection of a session's event stream until the server closes
 * it, the watchdog fires (resolves quietly so the caller reconnects) or
 * `signal` aborts. Errors opening the stream are thrown.
 */
export async function followStream(api: ApiClient, sessionId: string, options: FollowOptions): Promise<void> {
  const connection = new AbortController();
  const stop = () => connection.abort();
  options.signal.addEventListener('abort', stop);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(stop, options.watchdogMs ?? watchdogMs);
  };
  try {
    const response = await api.openStream(`/v1/sessions/${sessionId}/stream`, {
      signal: connection.signal,
      lastEventId: options.lastEventId ? String(options.lastEventId) : null,
    });
    const reader = response.body?.getReader();
    if (!reader) {
      throw new NetworkError('This device cannot read event streams.', false);
    }
    options.onOpen();
    arm();
    const decoder = new TextDecoder();
    const parser = new SseParser((message) => {
      const frame = parseFrame(message);
      if (frame) {
        options.onFrame(frame);
      }
    });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      arm();
      parser.push(decoder.decode(value, { stream: true }));
    }
  } catch (error) {
    if (connection.signal.aborted && !options.signal.aborted) {
      return;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', stop);
    connection.abort();
  }
}
