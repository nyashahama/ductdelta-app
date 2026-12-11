import { ApiClient } from '@/api/client';
import { ApiError } from '@/api/errors';

import { followStream, parseFrame, type StreamFrame } from './stream';

const card = {
  kind: 'ask',
  title: 'Is the outdoor fan running?',
  instruction: 'Look at the condenser fan.',
  choices: ['Yes', 'No'],
  safety: [],
  citations: [],
  hypotheses: [],
  seq: 4,
  step_number: 2,
  for_seq: 3,
  unverified_claims: false,
  safety_added_by_server: false,
};

/** A response whose body yields `chunks` and then, unless `hang`, ends. */
function streamResponse(chunks: string[], hang = false) {
  const encoder = new TextEncoder();
  let i = 0;
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    body: {
      getReader: () => ({
        read: () =>
          i < chunks.length
            ? Promise.resolve({ done: false, value: encoder.encode(chunks[i++]) })
            : hang
              ? new Promise<never>(() => undefined)
              : Promise.resolve({ done: true, value: undefined }),
      }),
    },
  };
}

function client(fetchImpl: (url: string, init: RequestInit) => Promise<unknown>) {
  return new ApiClient({
    baseUrl: 'https://api.test',
    appVersion: '1.0.0',
    getToken: () => 'token',
    onUnauthorized: () => undefined,
    onUpgradeRequired: () => undefined,
    fetch: fetchImpl as typeof fetch,
  });
}

describe('parseFrame', () => {
  it('reads cards, progress, superseded and errors', () => {
    expect(parseFrame({ id: '4', event: 'card', data: JSON.stringify(card) })).toMatchObject({ type: 'card', card: { seq: 4, title: card.title } });
    expect(parseFrame({ id: undefined, event: 'progress', data: '{"stage":"searching_manual"}' })).toEqual({ type: 'progress', stage: 'searching_manual', detail: undefined });
    expect(parseFrame({ id: undefined, event: 'progress', data: '{"stage":"new_stage"}' })).toMatchObject({ stage: 'waiting' });
    expect(parseFrame({ id: '7', event: 'superseded', data: '{"for_seq":5}' })).toEqual({ type: 'superseded', seq: 7, forSeq: 5 });
    expect(parseFrame({ id: '8', event: 'error', data: '{"code":"brain_unavailable","message":"Down","retryable":true}' })).toEqual({
      type: 'error',
      seq: 8,
      code: 'brain_unavailable',
      message: 'Down',
      retryable: true,
    });
    expect(parseFrame({ id: undefined, event: 'heartbeat', data: '{}' })).toEqual({ type: 'heartbeat' });
  });

  it('ignores frames it cannot trust', () => {
    expect(parseFrame({ id: '4', event: 'card', data: '{"kind":"ask"}' })).toBeNull();
    expect(parseFrame({ id: undefined, event: 'error', data: '{"code":"internal","message":"x","retryable":false}' })).toBeNull();
    expect(parseFrame({ id: '1', event: 'card', data: 'not json' })).toBeNull();
    expect(parseFrame({ id: '1', event: 'other', data: '{}' })).toBeNull();
  });
});

describe('followStream', () => {
  it('resumes from the last event and delivers frames split across chunks', async () => {
    let headers: Record<string, string> = {};
    const api = client(async (_url, init) => {
      headers = init.headers as Record<string, string>;
      const body = `event: progress\ndata: {"stage":"reading_pages"}\n\nid: 4\nevent: card\ndata: ${JSON.stringify(card)}\n\n`;
      return streamResponse([body.slice(0, 30), body.slice(30, 61), body.slice(61)]);
    });
    const frames: StreamFrame[] = [];
    const opened = jest.fn();
    await followStream(api, 's1', { signal: new AbortController().signal, lastEventId: 3, onOpen: opened, onFrame: (f) => frames.push(f) });
    expect(headers['Last-Event-ID']).toBe('3');
    expect(headers.Accept).toBe('text/event-stream');
    expect(headers.Authorization).toBe('Bearer token');
    expect(opened).toHaveBeenCalledTimes(1);
    expect(frames.map((f) => f.type)).toEqual(['progress', 'card']);
  });

  it('gives up quietly on a silent line so the caller reconnects', async () => {
    jest.useFakeTimers();
    try {
      const api = client(async (_url, init) => {
        const response = streamResponse([': hello\n\n'], true);
        const reader = response.body.getReader();
        return {
          ...response,
          body: {
            getReader: () => ({
              read: () =>
                new Promise((resolve, reject) => {
                  init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
                  void reader.read().then((r) => (r.done ? undefined : resolve(r)));
                }),
            }),
          },
        };
      });
      const done = followStream(api, 's1', { signal: new AbortController().signal, lastEventId: null, onOpen: () => undefined, onFrame: () => undefined, watchdogMs: 1000 });
      await jest.advanceTimersByTimeAsync(1500);
      await expect(done).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('throws when the server refuses the stream', async () => {
    const api = client(async () => ({ ok: false, status: 404, headers: new Headers(), text: async () => '{"code":"not_found"}' }));
    await expect(followStream(api, 's1', { signal: new AbortController().signal, lastEventId: null, onOpen: () => undefined, onFrame: () => undefined })).rejects.toBeInstanceOf(ApiError);
  });
});
