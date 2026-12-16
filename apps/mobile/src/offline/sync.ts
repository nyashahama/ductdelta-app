/**
 * Offline sync engine (design/17-mobile.md §4).
 *
 * Idle → UploadingBlobs → ReplayingBatch → Reconciling → Idle, with Backoff on
 * network or server errors. One run at a time. Every mutation is written to the
 * outbox before it is sent, so nothing a technician enters is lost.
 */
import { ZodError } from 'zod';

import { ApiError, ContractError, describeError, NetworkError, SaveInProgressError } from '@/api/errors';
import type { Problem, SyncResult, UploadSlot } from '@/api/schemas';
import { syncText } from '@/messages';

import type { SqlDatabase } from './database';
import { parseBody, type AttachmentRow, type Submission, type Outbox, type OutboxRow } from './outbox';

export const batchLimit = 25;
export const uploadTimeoutMs = 120_000;

export type SyncPhase = 'idle' | 'uploading' | 'replaying' | 'reconciling' | 'backoff' | 'offline' | 'blocked';
export type SyncTrigger = 'start' | 'online' | 'foreground' | 'enqueue' | 'manual' | 'timer';

export type SyncSnapshot = {
  phase: SyncPhase;
  countsFailed: boolean;
  pending: number;
  needsAttention: number;
  nextAttemptAt: number | null;
  /** The server stored these recordings. Only their transcripts are pending. */
  waitingForSpeech?: boolean;
  /** Earliest retry requested by the server. Local backoff may be longer. */
  retryAllowedAt: number | null;
  lastError: string | null;
  lastSyncedAt: number | null;
};

export type WireMutation = {
  id: string;
  resource_id: string;
  method: 'POST' | 'PATCH';
  path: string;
  if_match?: string;
  idempotency_key?: string;
  body: Record<string, unknown>;
};

export type SyncTransport = {
  createUpload(body: { kind: 'photo' | 'audio'; content_type: string; bytes: number }, signal: AbortSignal): Promise<UploadSlot>;
  put(attachment: AttachmentRow, slot: UploadSlot, signal: AbortSignal): Promise<void>;
  sync(mutations: WireMutation[], signal: AbortSignal): Promise<SyncResult[]>;
};

export type MutationOutcome =
  | { state: 'applied'; status: number; body: unknown }
  | { state: 'queued'; reason: 'offline' | 'retrying' | 'sending' }
  | { state: 'rejected'; status: number; problem: Problem | null; message: string };

/** Only bounds the screen's wait after the durable write. It never cancels delivery. */
export type ReplyWait = 'server' | 'local' | { replyWithinMs: number };

export type SyncEngineDeps = {
  outbox: Outbox;
  transport: SyncTransport;
  isOnline: () => boolean;
  now?: () => number;
  random?: () => number;
  schedule?: (task: () => void, delayMs: number) => () => void;
  onApplied?: (row: OutboxRow, result: SyncResult) => void;
  onRejected?: (row: OutboxRow) => void;
  /** Refresh observers once after local commits, including a partial batch. */
  onBatchEnd?: () => void;
  /** Save in the outbox transaction, then publish to the UI after commit. */
  saveResult?: (db: SqlDatabase, row: OutboxRow, result: SyncResult) => Promise<() => void>;
  onDraftRestored?: () => void;
  onFilesReleased?: (uris: string[]) => void;
  /** Called when the server refuses this client (401 or 426): stop syncing. */
  onBlocked?: (error: ApiError) => void;
  /** How long `submit` waits for its own result before reporting it queued. */
  waitMs?: number;
};

const defaultSchedule = (task: () => void, delayMs: number) => {
  const timer = setTimeout(task, delayMs);
  return () => clearTimeout(timer);
};

/** min(2^attempts, 60) seconds with ±20% jitter. */
export function backoffDelayMs(attempts: number, random: () => number = Math.random): number {
  const base = Math.min(2 ** attempts, 60) * 1000;
  const jitter = 1 + (random() * 0.4 - 0.2);
  return Math.round(base * jitter);
}

/**
 * Observations for one card travel together: if the 25-item limit would split
 * such a group, send the items before it first.
 */
export function cardGroup(row: Pick<OutboxRow, 'path' | 'method' | 'body_json'>): string | null {
  const match = /^\/v1\/sessions\/([^/]+)\/events$/.exec(row.path);
  if (!match || row.method !== 'POST') {
    return null;
  }
  const payload = parseBody(row).payload as { for_card_seq?: unknown } | undefined;
  return typeof payload?.for_card_seq === 'number' ? `${match[1]}:${payload.for_card_seq}` : null;
}

/** Pick the latest boundary outside a card's observations or job setup.
 * With a limit of 25, a group starting at item 25 could extend to item 49.
 */
export function trimBatch(rows: OutboxRow[], limit = batchLimit): OutboxRow[] {
  if (rows.length <= limit) return rows;
  const spans = new Map<string, { first: number; last: number }>();
  rows.forEach((row, index) => {
    const key = cardGroup(row) ?? (/^\/v1\/(jobs|sites|assets)(\/|$)/.test(row.path) ? 'job:' + row.resource_id : null);
    if (!key) return;
    const span = spans.get(key);
    if (span) span.last = index;
    else spans.set(key, { first: index, last: index });
  });

  let cut = limit;
  for (const { first, last } of [...spans.values()].reverse()) {
    if (first < cut && last >= cut && last - first < limit) cut = first;
  }
  // Overlapping groups may be impossible to keep together. Always make progress.
  return rows.slice(0, cut || limit);
}

function toWire(row: OutboxRow): WireMutation {
  const wire: WireMutation = { id: row.id, resource_id: row.resource_id, method: row.method, path: row.path, body: parseBody(row) };
  if (row.if_match) {
    wire.if_match = row.if_match;
  }
  if (row.idempotency_key) {
    wire.idempotency_key = row.idempotency_key;
  }
  return wire;
}

// A duplicate receipt cannot tell us which result belongs to this change.
// Keep that ID for retry without holding back unrelated confirmations.
function receiptsById(results: SyncResult[]) {
  const receipts = new Map<string, SyncResult | null>();
  for (const result of results) {
    const { id, status } = result;
    const valid = Number.isInteger(status) && ((status >= 200 && status < 300) || (status >= 400 && status < 600));
    receipts.set(id, valid && !receipts.has(id) ? result : null);
  }
  return receipts;
}

function transient(error: unknown): boolean {
  if (error instanceof NetworkError || error instanceof ContractError) {
    return true;
  }
  if (error instanceof ApiError) {
    return error.status >= 500 || error.status === 429 || error.status === 408;
  }
  return false;
}

// After dispatch the server might already have saved the batch.
const unconfirmed = syncText.unconfirmedSave;

function batchMessage(error: unknown) {
  return error instanceof NetworkError ? unconfirmed : describeError(error);
}

// Only this per-event problem comes from the server's post-commit speech
// step. A general 503 or an unsuccessful upload may precede the write.
function needsTranscript(row: OutboxRow, result: SyncResult): boolean {
  return result.status === 503 && result.problem?.code === 'degraded' &&
    result.problem.degraded_features?.includes('typed_input') === true &&
    row.method === 'POST' && /^\/v1\/sessions\/[^/]+\/events$/.test(row.path) &&
    parseBody(row).kind === 'audio';
}

type Waiter = (outcome: MutationOutcome) => void;

export class SyncEngine {
  private state: SyncSnapshot = { phase: 'idle', countsFailed: false, pending: 0, needsAttention: 0, nextAttemptAt: null, retryAllowedAt: null, lastError: null, lastSyncedAt: null };
  private readonly listeners = new Set<(snapshot: SyncSnapshot) => void>();
  private readonly waiters = new Map<string, Waiter>();
  private readonly submitting = new Set<string>();
  private running: Promise<void> | null = null;
  private transfer: AbortController | null = null;
  private rerun = false;
  private failures = 0;
  private speechFailures = 0;
  private speech?: { ids: Set<string>; retryAt: number; message: string };
  private paused = false;
  private interrupted = false;
  private cancelTimer: (() => void) | null = null;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly schedule: (task: () => void, delayMs: number) => () => void;

  constructor(private readonly deps: SyncEngineDeps) {
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.schedule = deps.schedule ?? defaultSchedule;
  }

  snapshot(): SyncSnapshot {
    return this.state;
  }

  subscribe(listener: (snapshot: SyncSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<SyncSnapshot>): void {
    const next = { ...this.state, ...patch };
    next.waitingForSpeech = next.phase === 'backoff' && next.pending > 0 && next.pending === this.speech?.ids.size;
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  /** Count failures invalidate badges, never the committed edit or receipt. */
  async refreshCounts(): Promise<boolean> {
    let counts;
    try {
      counts = await this.deps.outbox.status();
    } catch {
      this.set({ countsFailed: true });
      return false;
    }
    this.set({ ...counts, countsFailed: false });
    return true;
  }

  /** Leave the old connection without starting a second writer to the queue. */
  connectionLost(): void {
    // Let the queue worker settle sends. A new save may still be writing
    // locally and must get a chance to start replay after it commits.
    this.transfer?.abort();
  }

  /** Stop replay before signing out, including a batch waiting on an upload. */
  pause(): void {
    this.paused = true;
    // A response can arrive during an update block, including halfway
    // through saving its receipts. Requeue only rows still in flight.
    if (this.running) this.interrupted = true;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.resolveAllQueued('retrying');
  }

  /** Clears the blocked state after the person signs in again or updates. */
  unblock(): void {
    this.paused = false;
    if (this.state.phase === 'blocked') {
      this.set({ phase: 'idle' });
    }
  }

  /**
   * Saves a mutation locally, then sends it when possible. Resolves with the
   * server's answer when it arrives in time, or `queued` when it will be sent
   * later. Evidence that does not advance a diagnosis can return as soon
   * as its local transaction commits. It still follows the same replay
   * and refusal path as other mutations.
   */
  async submit(input: Submission, waitFor: ReplyWait = 'server'): Promise<MutationOutcome> {
    // A second save from the same draft must not replace the first
    // listener. A fast acknowledgement can remove it before enqueue returns.
    if (this.submitting.has(input.id)) throw new SaveInProgressError();
    this.submitting.add(input.id);
    try {
      return await this.save(input, waitFor);
    } finally {
      this.submitting.delete(input.id);
    }
  }

  private async save(input: Submission, waitFor: ReplyWait): Promise<MutationOutcome> {
    // Foreground sync can see the row as soon as its transaction commits.
    // Subscribe before enqueue so even that first acknowledgement reaches the form.
    let cancelDeadline: (() => void) | undefined;
    const outcome = new Promise<MutationOutcome>((resolve) => {
      this.waiters.set(input.id, (result) => {
        cancelDeadline?.();
        resolve(result);
      });
    });
    try {
      const files = await this.deps.outbox.enqueue(input);
      if (files.length) this.deps.onFilesReleased?.(files);
      if (input.replaceUnit?.report || input.replaceUnit?.draft) this.deps.onDraftRestored?.();
    } catch (error) {
      this.waiters.delete(input.id);
      throw error;
    }
    await this.refreshCounts();
    if (!this.waiters.has(input.id)) return outcome;
    if (!this.deps.isOnline()) {
      this.set({ phase: 'offline' });
      this.resolve(input.id, { state: 'queued', reason: 'offline' });
    } else if (this.paused || (this.state.phase === 'backoff' && !this.speech) || this.state.phase === 'blocked') {
      this.resolve(input.id, { state: 'queued', reason: 'retrying' });
    } else {
      if (waitFor === 'local') {
        this.resolve(input.id, { state: 'queued', reason: 'sending' });
      } else {
        const shortWait = typeof waitFor === 'object';
        const delay = shortWait ? waitFor.replyWithinMs : this.deps.waitMs ?? 25_000;
        cancelDeadline = this.schedule(() => this.resolve(input.id, {
          state: 'queued', reason: shortWait ? 'sending' : 'retrying',
        }), delay);
      }
      void this.trigger('enqueue');
    }
    return outcome;
  }

  private resolve(id: string, outcome: MutationOutcome): void {
    const waiter = this.waiters.get(id);
    if (waiter) {
      this.waiters.delete(id);
      waiter(outcome);
    }
  }

  private resolveAllQueued(reason: 'offline' | 'retrying'): void {
    for (const id of [...this.waiters.keys()]) {
      this.resolve(id, { state: 'queued', reason });
    }
  }

  trigger(reason: SyncTrigger): Promise<void> {
    if (this.paused) return Promise.resolve();
    if (this.state.phase === 'blocked' && reason !== 'manual') {
      return this.running ?? Promise.resolve();
    }
    // An app resume, a quick reconnect or a tap can interrupt local
    // backoff, but must not shorten an explicit Retry-After.
    const remaining = (this.state.retryAllowedAt ?? 0) - this.now();
    if (remaining > 0) {
      if (this.state.phase !== 'backoff') this.set({ phase: 'backoff' });
      if (!this.cancelTimer) this.scheduleRetry(remaining);
      return this.running ?? Promise.resolve();
    }
    if (this.state.phase === 'backoff' && reason === 'enqueue' && !this.speech) {
      return this.running ?? Promise.resolve();
    }
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.cancelTimer?.();
    this.cancelTimer = null;
    // A fresh change can pass a committed recording. Keep the original
    // speech deadline so edits neither hammer nor starve the provider.
    if (reason !== 'enqueue') this.speech = undefined;
    this.running = (async () => {
      try {
        do {
          this.rerun = false;
          if (this.interrupted && !this.paused) {
            this.interrupted = false;
            await this.deps.outbox.recover();
          }
          await this.run();
        } while (this.rerun && this.state.phase !== 'backoff' && this.state.phase !== 'blocked' && this.state.phase !== 'offline');
      } catch (error) {
        // The transaction that records a receipt can fail after the server
        // committed. Recover those rows and reuse the original IDs on retry.
        this.interrupted = true;
        this.backoff(error);
      } finally {
        this.running = null;
        await this.refreshCounts();
      }
    })();
    return this.running;
  }

  private backoff(error: unknown, message = describeError(error)): void {
    if (this.paused) return;
    this.speech = undefined;
    const now = this.now();
    const requested = error instanceof ApiError ? (error.retryAfterSeconds ?? 0) * 1000 : 0;
    const delay = Math.max(backoffDelayMs(this.failures++, this.random), requested);
    this.set({
      phase: 'backoff', nextAttemptAt: now + delay,
      retryAllowedAt: requested > 0 ? now + requested : null,
      lastError: message,
    });
    this.resolveAllQueued('retrying');
    this.scheduleRetry(delay);
  }

  private scheduleRetry(delay: number) {
    this.cancelTimer = this.schedule(() => {
      this.cancelTimer = null;
      void this.trigger('timer');
    }, delay);
  }

  private block(error: ApiError): void {
    this.set({ phase: 'blocked', lastError: describeError(error) });
    this.resolveAllQueued('retrying');
    this.deps.onBlocked?.(error);
  }

  private async reject(row: OutboxRow, status: number, problem: Problem | null, message: string): Promise<void> {
    const setup = row.path === '/v1/sites' || row.path === '/v1/assets' || row.path === '/v1/jobs' ||
      (row.method === 'PATCH' && row.path === '/v1/jobs/' + row.resource_id);
    const skipped = await this.deps.outbox.needsAttention(row.id, status, problem, message, setup);
    if (this.paused) return;
    this.deps.onRejected?.(row);
    this.resolve(row.id, { state: 'rejected', status, problem, message });
    for (const id of skipped) {
      this.resolve(id, { state: 'rejected', status: 424, problem: { code: 'dependency_failed' }, message });
    }
  }

  private async run(): Promise<void> {
    const { outbox } = this.deps;
    for (;;) {
      if (this.paused) return;
      if (!this.deps.isOnline()) {
        this.set({ phase: 'offline' });
        this.resolveAllQueued('offline');
        return;
      }
      const deferred = this.speech?.ids;
      const pending = await outbox.pending(batchLimit * 2 - 1 + (deferred?.size ?? 0));
      if (this.paused) return;
      const candidates = deferred ? pending.filter(row => !deferred.has(row.id)) : pending;
      if (!this.deps.isOnline()) continue;
      if (candidates.length === 0) {
        if (this.speech && pending.length) {
          if (this.rerun) {
            this.rerun = false;
            continue;
          }
          const { retryAt, message } = this.speech;
          this.set({ phase: 'backoff', nextAttemptAt: retryAt, retryAllowedAt: null, lastError: message });
          this.scheduleRetry(Math.max(0, retryAt - this.now()));
          return;
        }
        this.speech = undefined;
        this.speechFailures = 0;
        this.set({ phase: 'idle', nextAttemptAt: null, retryAllowedAt: null, lastError: null });
        return;
      }
      this.transfer = new AbortController();
      try {
        if (await this.replayBatch(trimBatch(candidates), this.transfer.signal) === 'stop') return;
      } finally {
        this.transfer = null;
        if (!this.paused) this.deps.onBatchEnd?.();
      }
    }
  }

  private async replayBatch(batch: OutboxRow[], signal: AbortSignal): Promise<'next' | 'stop'> {
    const { outbox } = this.deps;
    this.set({ phase: 'uploading' });
    const waiting = (await outbox.attachments(batch.map((r) => r.id))).filter((a) => a.uploaded_key === null);
    const refused = new Set<string>();
    for (const attachment of waiting) {
      if (this.paused) return 'stop';
      if (signal.aborted) return 'next';
      if (refused.has(attachment.mutation_id)) {
        continue;
      }
      try {
        const slot = await this.deps.transport.createUpload({
          kind: attachment.kind,
          content_type: attachment.content_type,
          bytes: attachment.bytes,
        }, signal);
        if (this.paused) return 'stop';
        if (signal.aborted) return 'next';
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal.addEventListener('abort', abort);
        const cancel = this.schedule(abort, uploadTimeoutMs);
        try {
          await this.deps.transport.put(attachment, slot, controller.signal);
        } finally {
          cancel();
          signal.removeEventListener('abort', abort);
        }
        await outbox.markUploaded(attachment, slot.key);
      } catch (error) {
        if (signal.aborted && !(error instanceof ApiError)) return 'next';
        if (error instanceof ApiError && (error.status === 401 || error.status === 426)) {
          this.block(error);
          return 'stop';
        }
        if (transient(error)) {
          const interrupted = attachment.kind === 'photo'
            ? syncText.photoInterrupted
            : syncText.audioInterrupted;
          this.backoff(error, error instanceof NetworkError ? interrupted : undefined);
          return 'stop';
        }
        const row = batch.find((r) => r.id === attachment.mutation_id);
        if (row) {
          const status = error instanceof ApiError ? error.status : 400;
          await this.reject(row, status, error instanceof ApiError ? error.problem : null, describeError(error));
        }
        refused.add(attachment.mutation_id);
      }
    }
    batch = (await outbox.rows(batch.map((r) => r.id))).filter((r) => r.status === 'pending');
    if (batch.length === 0 || signal.aborted) return 'next';

    this.set({ phase: 'replaying' });
    const ids = batch.map((r) => r.id);
    await outbox.markSyncing(ids);
    if (this.paused || signal.aborted) {
      await outbox.retryLater(ids, null, null);
      return this.paused ? 'stop' : 'next';
    }
    let results: SyncResult[];
    try {
      results = await this.deps.transport.sync(batch.map(toWire), signal);
      if (this.paused) return 'stop';
    } catch (error) {
      if (this.paused) return 'stop';
      // A late response may still carry a refusal or a Retry-After.
      // Only an interrupted send can resume immediately on the new link.
      if (signal.aborted && !(error instanceof ApiError)) {
        await outbox.retryLater(ids, null, unconfirmed);
        return 'next';
      }
      const message = batchMessage(error);
      await outbox.retryLater(ids, error instanceof ApiError ? error.status : null, message);
      if (error instanceof ApiError && (error.status === 401 || error.status === 426)) {
        this.block(error);
        return 'stop';
      }
      if (transient(error)) {
        this.backoff(error, message);
        return 'stop';
      }
      // The server refused the batch itself; hold each item for review.
      for (const row of batch) {
        await this.reject(row, error instanceof ApiError ? error.status : 400, error instanceof ApiError ? error.problem : null, describeError(error));
      }
      return 'next';
    }

    this.set({ phase: 'reconciling' });
    const byId = receiptsById(results);
    const delayed = new Map<string, string>();
    let retryError: ApiError | NetworkError | undefined;
    const keepUnconfirmed = async (row: OutboxRow) => {
      await outbox.retryLater([row.id], null, unconfirmed);
      delayed.set(row.resource_id, unconfirmed);
      retryError ??= new NetworkError('Missing or ambiguous result in sync reply');
    };
    for (const row of batch) {
      if (this.paused) return 'stop';
      const result = byId.get(row.id);
      if (!result) {
        await keepUnconfirmed(row);
        continue;
      }
      if (result.status >= 200 && result.status < 300) {
        let publish: (() => void) | undefined;
        let files: string[];
        try {
          files = await outbox.complete(row.id, async db => {
            publish = await this.deps.saveResult?.(db, row, result);
          });
        } catch (error) {
          // A bad receipt rolls back just this change. Storage failures still
          // interrupt the batch and recover all remaining sends together.
          if (!(error instanceof ContractError || error instanceof ZodError)) throw error;
          await keepUnconfirmed(row);
          continue;
        }
        if (files.length > 0) {
          this.deps.onFilesReleased?.(files);
        }
        if (this.paused) return 'stop';
        publish?.();
        this.deps.onApplied?.(row, result);
        this.resolve(row.id, { state: 'applied', status: result.status, body: result.body });
      } else if (needsTranscript(row, result)) {
        const message = describeError(new ApiError(result.status, result.problem ?? null));
        await outbox.retryLater([row.id], result.status, message);
        this.speech ??= {
          ids: new Set(), message, retryAt: this.now() + backoffDelayMs(this.speechFailures++, this.random),
        };
        this.speech.ids.add(row.id);
        this.resolve(row.id, { state: 'queued', reason: 'retrying' });
      } else if (result.status >= 500 || result.status === 429 || result.status === 408 ||
        (result.status === 424 && delayed.has(row.resource_id))) {
        const error = new ApiError(result.status, result.problem ?? null);
        const cause = result.status === 424 ? delayed.get(row.resource_id) : undefined;
        const message = cause ?? describeError(error);
        delayed.set(row.resource_id, message);
        await outbox.retryLater([row.id], result.status, message);
        this.resolve(row.id, { state: 'queued', reason: 'retrying' });
        // A dependent 424 must not hide the reason the first change was delayed.
        retryError ??= error;
      } else {
        const error = new ApiError(result.status, result.problem ?? null);
        await this.reject(row, result.status, result.problem ?? null, describeError(error));
      }
    }
    await this.refreshCounts();
    if (retryError) {
      this.backoff(retryError, batchMessage(retryError));
      return 'stop';
    }
    this.failures = 0;
    this.set({ lastError: null });
    return 'next';
  }
}
