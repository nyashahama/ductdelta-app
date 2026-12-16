import { Platform } from 'react-native';
import type { z } from 'zod';

import { ApiError, ContractError, NetworkError, retryShortLimit } from './errors';
import { uuidv7 } from './ids';
import { ProblemSchema } from './schemas';

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export type RequestOptions<T> = {
  body?: unknown;
  schema?: z.ZodType<T>;
  query?: Record<string, string | number | undefined | null>;
  ifMatch?: number | string;
  idempotencyKey?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Only for actions safe to repeat after an explicit pre-admission refusal. */
  retryBriefRefusal?: boolean;
  /** Skip the global 401 handler (used while signing in). */
  anonymous?: boolean;
};

export type ReadOptions = Pick<RequestOptions<unknown>, 'signal' | 'retryBriefRefusal'>;

export type ApiResponse<T> = { status: number; data: T; headers: Headers };

export type ClientHooks = {
  getToken: () => string | null;
  onUnauthorized: () => void;
  onUpgradeRequired: (retired: boolean) => void | Promise<void>;
};

export type ClientConfig = ClientHooks & {
  baseUrl: string;
  appVersion: string;
  fetch?: typeof fetch;
};

/** Mutations must finish inside the server's 15-second deadline. */
export const defaultTimeoutMs = 20_000;

export function quoteVersion(version: number | string): string {
  const text = String(version);
  return text.startsWith('"') ? text : `"${text}"`;
}

function retryAfter(headers: Headers): number | null {
  const value = headers.get('Retry-After');
  if (!value) {
    return null;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

// Reloads can paint and reconnect while waiting for a new document.
// A normal link may download a file or return 204 and leave the page
// running, so only mark those departures on pagehide.
let reload: AbortSignal | undefined;
let pageHidden = false;
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.navigation?.addEventListener('navigate', event => {
    if (event.navigationType === 'reload') reload = event.signal;
  });
  window.addEventListener('pagehide', () => { pageHidden = true; });
  window.addEventListener('pageshow', event => {
    pageHidden = false;
    if (event.persisted) reload = undefined;
  });
}

// A suspended tab must still honour cancellation and deadlines.
function nextPageFrame(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const frame = requestAnimationFrame(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    });
    function cancel() {
      cancelAnimationFrame(frame);
      resolve();
    }
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export class ApiClient {
  constructor(private readonly config: ClientConfig) {}

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  /** Local cleanup locks the app and forgets the bearer immediately. Only
   * this request may finish using it. Its replies cannot affect a new login. */
  async revokeSession(path: string): Promise<void> {
    const token = this.config.getToken();
    if (!token) return;
    const departing = new ApiClient({
      ...this.config, getToken: () => token,
      onUnauthorized: () => undefined, onUpgradeRequired: () => undefined,
    });
    await retryShortLimit(() => departing.request('POST', path, { timeoutMs: 5_000 }));
  }

  url(path: string, query?: RequestOptions<unknown>['query']): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== '') {
        params.set(key, String(value));
      }
    }
    const search = params.toString();
    return `${this.config.baseUrl}${path}${search ? `?${search}` : ''}`;
  }

  headers(extra?: Record<string, string>, anonymous = false): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-App-Version': this.config.appVersion,
      'X-Request-ID': uuidv7(),
      ...extra,
    };
    const token = anonymous ? null : this.config.getToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  async request<T = unknown>(method: Method, path: string, options: RequestOptions<T> = {}): Promise<ApiResponse<T>> {
    const extra: Record<string, string> = { ...options.headers };
    if (options.body !== undefined) {
      extra['Content-Type'] = 'application/json';
    }
    if (options.ifMatch !== undefined) {
      extra['If-Match'] = quoteVersion(options.ifMatch);
    }
    if (options.idempotencyKey) {
      extra['Idempotency-Key'] = options.idempotencyKey;
    }
    const token = this.config.getToken();
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    options.signal?.addEventListener('abort', onAbort);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? defaultTimeoutMs);
    try {
      const replay = method === 'POST' && path === '/v1/sync';
      const automatic = Platform.OS === 'web' && (method === 'GET' || replay);
      if (automatic && !controller.signal.aborted) await nextPageFrame(controller.signal);
      const url = this.url(path, options.query);
      const body = options.body === undefined ? undefined : JSON.stringify(options.body);
      const send = async () => {
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Request aborted');
        this.checkSession(token);
        if (automatic && (pageHidden || (reload && !reload.aborted))) {
          throw new Error('Leaving this page');
        }
        const response = await (this.config.fetch ?? fetch)(url, {
          method, headers: this.headers(extra, options.anonymous), body, signal: controller.signal,
        });
        return this.read(path, response, options, token);
      };
      return await (options.retryBriefRefusal ? retryShortLimit(send) : send());
    } catch (error) {
      if (options.signal?.aborted || error instanceof ApiError || error instanceof ContractError) {
        throw error;
      }
      throw new NetworkError(error instanceof Error ? error.message : 'Network request failed', controller.signal.aborted);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  private checkSession(token: string | null) {
    if (token !== this.config.getToken()) {
      throw new ApiError(401, { code: 'unauthenticated' });
    }
  }

  /** The viewer owns the deadline, including decoding. A retry belongs
   * to the original visit and must never borrow a new login's credentials. */
  async readPhoto(path: string, signal: AbortSignal): Promise<Blob> {
    const token = this.config.getToken();
    return retryShortLimit(async () => {
      if (signal.aborted) throw new Error('Photo closed');
      this.checkSession(token);
      const response = await (this.config.fetch ?? fetch)(this.url(path), {
        headers: this.headers({ Accept: 'image/jpeg, image/png' }),
        signal, cache: 'no-store', redirect: 'error',
      });
      if (signal.aborted) throw new Error('Photo closed');
      if (!response.ok) await this.read(path, response, {}, token);
      if (!['image/jpeg', 'image/png'].includes(response.headers.get('Content-Type') ?? '')) {
        throw new ContractError(path, 'invalid photo type');
      }
      const photo = await response.blob();
      this.checkSession(token);
      return photo;
    });
  }

  private async read<T>(path: string, response: Response, options: RequestOptions<T>, token: string | null): Promise<ApiResponse<T>> {
    const text = await response.text();
    this.checkSession(token);
    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        if (response.ok) {
          throw new ContractError(path, 'body is not JSON');
        }
      }
    }
    if (!response.ok) {
      const parsed = ProblemSchema.safeParse(json);
      const error = new ApiError(response.status, parsed.success ? parsed.data : null, retryAfter(response.headers));
      if (response.status === 401 && !options.anonymous) {
        this.config.onUnauthorized();
      }
      if (response.status === 426) {
        await this.config.onUpgradeRequired(parsed.success && parsed.data.code === 'upgrade_required');
      }
      throw error;
    }
    if (!options.schema) {
      return { status: response.status, data: json as T, headers: response.headers };
    }
    const parsed = options.schema.safeParse(json);
    if (!parsed.success) {
      throw new ContractError(path, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    return { status: response.status, data: parsed.data, headers: response.headers };
  }

  /**
   * Opens a server-sent event stream and returns the response for the caller
   * to read. The timeout covers connecting only; `signal` ends the stream.
   */
  async openStream(path: string, options: { signal: AbortSignal; lastEventId?: string | null; connectTimeoutMs?: number }): Promise<Response> {
    const token = this.config.getToken();
    const extra: Record<string, string> = { Accept: 'text/event-stream' };
    if (options.lastEventId) {
      extra['Last-Event-ID'] = options.lastEventId;
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (options.signal.aborted) controller.abort();
    options.signal.addEventListener('abort', onAbort);
    const timer = setTimeout(() => controller.abort(), options.connectTimeoutMs ?? defaultTimeoutMs);
    let response: Response;
    try {
      response = await (this.config.fetch ?? fetch)(this.url(path), { method: 'GET', headers: this.headers(extra), signal: controller.signal });
      if (!response.ok) {
        await this.read(path, response, {}, token);
      }
      this.checkSession(token);
    } catch (error) {
      const timedOut = controller.signal.aborted;
      controller.abort();
      options.signal.removeEventListener('abort', onAbort);
      if (options.signal.aborted || error instanceof ApiError) {
        throw error;
      }
      throw new NetworkError(error instanceof Error ? error.message : 'Stream failed to open', timedOut);
    } finally {
      clearTimeout(timer);
    }
    return response;
  }

  async get<T>(path: string, schema: z.ZodType<T>, options: Omit<RequestOptions<T>, 'schema'> = {}): Promise<T> {
    return (await this.request('GET', path, { ...options, schema })).data;
  }

  async post<T>(path: string, body: unknown, schema: z.ZodType<T>, options: Omit<RequestOptions<T>, 'schema' | 'body'> = {}): Promise<T> {
    return (await this.request('POST', path, { ...options, body, schema })).data;
  }
}
