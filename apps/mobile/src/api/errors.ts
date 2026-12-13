import type { Problem } from './schemas';

/** The server answered with an error status (RFC 9457 problem details). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem | null,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(problem?.detail ?? problem?.code ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }

  get code(): string {
    return this.problem?.code ?? (this.status >= 500 ? 'internal' : 'bad_request');
  }
}

/** The request never produced an HTTP response: offline, DNS, TLS or timeout. */
export class NetworkError extends Error {
  constructor(
    message: string,
    readonly timedOut = false,
  ) {
    super(message);
    this.name = 'NetworkError';
  }
}

/** The response did not match the contract this build was written for. */
export class ContractError extends Error {
  constructor(readonly path: string, detail: string) {
    super(`Unexpected response from ${path}: ${detail}`);
    this.name = 'ContractError';
  }
}

export function isOffline(error: unknown): boolean {
  return error instanceof NetworkError;
}

export function recordUnavailable(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 410);
}

export function retryableRead(error: unknown): boolean {
  return !(error instanceof ContractError) && (!(error instanceof ApiError) ||
    error.status === 408 || error.status === 429 || error.status >= 500);
}

export function shortRateLimit(error: unknown): boolean {
  return error instanceof ApiError && error.status === 429 &&
    error.retryAfterSeconds !== null && error.retryAfterSeconds <= 1;
}

/** For account checks and sign-out, which run outside the query cache.
 * Only a short, explicit refusal is safe to retry here. */
export async function retryShortLimit<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (attempt >= 2 || !shortRateLimit(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 1000));
    }
  }
}

function retryInterval(seconds: number): string {
  if (seconds < 60) {
    const rounded = Math.ceil(seconds);
    return rounded === 1 ? '1 second' : `${rounded} seconds`;
  }
  const m = Math.ceil(seconds / 60);
  return m === 1 ? '1 minute' : `${m} minutes`;
}

/** Plain-language copy for an error, written for a technician on a roof. */
export function describeError(error: unknown): string {
  if (error instanceof NetworkError) {
    return error.timedOut
      ? 'The connection timed out. Check your signal and try again.'
      : 'No connection. Reconnect and try again.';
  }
  if (error instanceof ContractError) {
    return 'This version of the app could not read the reply. Update the app and try again.';
  }
  if (!(error instanceof ApiError)) {
    return 'Something went wrong. Try again.';
  }
  const fieldMessage = error.problem?.errors?.[0]?.message;
  switch (error.code) {
    case 'validation':
      return fieldMessage ?? error.problem?.detail ?? 'Check the highlighted details and try again.';
    case 'invalid_code':
      return 'That code did not work. Check the latest email and try again.';
    case 'unauthenticated':
      return 'Your session ended. Sign in again.';
    case 'forbidden':
      return 'Your role does not allow this. Ask your lead.';
    case 'not_found':
      return 'This record is missing or you no longer have access to it.';
    case 'conflict':
      return error.problem?.detail ?? 'This conflicts with a record that already exists.';
    case 'invalid_transition':
      return 'The diagnosis has moved on since this was sent.';
    case 'idempotency_mismatch':
      return 'This change was already sent with different details.';
    case 'version_mismatch':
      return 'Someone else changed this record. Review the latest version and try again.';
    case 'too_large':
      return 'That file is too large to send.';
    case 'upgrade_required':
      return 'Update DuctDelta to keep working.';
    case 'rate_limited':
      if (error.retryAfterSeconds === 0) {
        return 'Too many attempts. Try again.';
      }
      return error.retryAfterSeconds
        ? `Too many attempts. Try again in ${retryInterval(error.retryAfterSeconds)}.`
        : 'Too many attempts. Wait a few minutes and try again.';
    case 'storage_pressure':
      return 'The server cannot accept new files right now. Try again later.';
    case 'degraded':
      return error.problem?.degraded_features?.includes('typed_input')
        ? 'Voice transcription is unavailable. You can type instead.'
        : 'The assistant is unavailable right now.';
    case 'dependency_failed':
      return 'An earlier change this depends on was not accepted.';
    default:
      return error.status >= 500 ? 'Something went wrong on our side. Try again.' : (error.problem?.detail ?? 'That did not work. Try again.');
  }
}
