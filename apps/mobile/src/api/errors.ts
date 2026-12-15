import { errorText } from '@/messages';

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

/** Another form still owns the result for the same saved change. */
export class SaveInProgressError extends Error {}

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

/** For operations outside the query cache. Only a short, explicit refusal
 * is safe to retry here. The caller owns cancellation and session checks. */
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
  return seconds < 60
    ? errorText.seconds(Math.ceil(seconds))
    : errorText.minutes(Math.ceil(seconds / 60));
}

/** Plain-language copy for an error, written for a technician on a roof. */
export function describeError(error: unknown): string {
  if (error instanceof SaveInProgressError) return errorText.saving;
  if (error instanceof NetworkError) {
    return error.timedOut
      ? errorText.timedOut
      : errorText.reconnect;
  }
  if (error instanceof ContractError) {
    return errorText.unreadable;
  }
  if (!(error instanceof ApiError)) {
    return errorText.unexpected;
  }
  const fieldMessage = error.problem?.errors?.[0]?.message;
  switch (error.code) {
    case 'validation':
      return fieldMessage ?? error.problem?.detail ?? errorText.validation;
    case 'invalid_code':
      return errorText.invalidCode;
    case 'unauthenticated':
      return errorText.expired;
    case 'forbidden':
      return errorText.forbidden;
    case 'upload_not_found':
      return error.status === 404 ? errorText.uploadMissing : errorText.tryAgain;
    case 'not_found':
      return errorText.missing;
    case 'conflict':
      return error.problem?.detail ?? errorText.conflict;
    case 'invalid_transition':
      return errorText.movedOn;
    case 'idempotency_mismatch':
      return errorText.differentDetails;
    case 'version_mismatch':
      return errorText.versionChanged;
    case 'too_large':
      return errorText.fileTooLarge;
    case 'upgrade_required':
      return errorText.upgrade;
    case 'rate_limited':
      if (error.retryAfterSeconds === 0) {
        return errorText.rateLimit;
      }
      return error.retryAfterSeconds
        ? errorText.retryIn(retryInterval(error.retryAfterSeconds))
        : errorText.rateLimitWait;
    case 'storage_pressure':
      return errorText.filesUnavailable;
    case 'degraded':
      return error.problem?.degraded_features?.includes('typed_input')
        ? errorText.typeInstead
        : errorText.assistantUnavailable;
    case 'dependency_failed':
      return errorText.dependencyFailed;
    default:
      return error.status >= 500 ? errorText.server : (error.problem?.detail ?? errorText.tryAgain);
  }
}
