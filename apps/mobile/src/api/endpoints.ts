import { z } from 'zod';

import type { ApiClient } from './client';
import {
  AssetDetailSchema,
  AssetIdentificationSchema,
  AssetSchema,
  AuthSessionSchema,
  EquipmentModelSchema,
  FixRecordDraftSchema,
  FixRecordSchema,
  type FixRecordInput,
  JobDetailSchema,
  WorkdayJobSchema,
  LibrarySearchSchema,
  MeSchema,
  type Page,
  PageSchema,
  PrefetchSchema,
  SessionPositionSchema,
  SessionWithEventsSchema,
  SiteSchema,
  UploadSlotSchema,
  VerifyResponseSchema,
  pageOf,
  type FixRecordDraft,
} from './schemas';

/**
 * Every endpoint the app calls. contract.test.ts checks each against
 * design/openapi.yaml.
 */
export const endpointCatalog: readonly { method: string; path: string; query?: readonly string[] }[] = [
  { method: 'POST', path: '/v1/auth/email/start' },
  { method: 'POST', path: '/v1/auth/email/verify' },
  { method: 'POST', path: '/v1/auth/sign-out' },
  { method: 'GET', path: '/v1/auth/sessions' },
  { method: 'DELETE', path: '/v1/auth/sessions/{id}' },
  { method: 'GET', path: '/v1/me' },
  { method: 'GET', path: '/v1/sites', query: ['q', 'cursor', 'limit'] },
  { method: 'POST', path: '/v1/sites' },
  { method: 'GET', path: '/v1/assets', query: ['site_id', 'q', 'manufacturer', 'serial', 'cursor', 'limit'] },
  { method: 'POST', path: '/v1/assets' },
  { method: 'POST', path: '/v1/assets/identify' },
  { method: 'GET', path: '/v1/assets/{id}' },
  { method: 'GET', path: '/v1/assets/{id}/nameplate' },
  { method: 'GET', path: '/v1/equipment-models', query: ['q'] },
  { method: 'GET', path: '/v1/jobs', query: ['assigned', 'view', 'cursor', 'q', 'include', 'limit'] },
  { method: 'POST', path: '/v1/jobs' },
  { method: 'GET', path: '/v1/jobs/{id}' },
  { method: 'PATCH', path: '/v1/jobs/{id}' },
  { method: 'POST', path: '/v1/jobs/{id}/cancel' },
  { method: 'GET', path: '/v1/jobs/{id}/follow-up' },
  { method: 'POST', path: '/v1/jobs/{id}/follow-up' },
  { method: 'POST', path: '/v1/jobs/{id}/close' },
  { method: 'POST', path: '/v1/jobs/{id}/symptom-transcript' },
  { method: 'POST', path: '/v1/sessions' },
  { method: 'GET', path: '/v1/sessions/{id}' },
  { method: 'GET', path: '/v1/sessions/{id}/help' },
  { method: 'POST', path: '/v1/sessions/{id}/help' },
  { method: 'POST', path: '/v1/sessions/{id}/help/{request}/cancel' },
  { method: 'GET', path: '/v1/help', query: ['offset'] },
  { method: 'GET', path: '/v1/help/{request}' },
  { method: 'POST', path: '/v1/help/{request}/respond' },
  { method: 'POST', path: '/v1/sessions/{id}/events' },
  { method: 'GET', path: '/v1/sessions/{id}/events/{event}/photos/{number}' },
  { method: 'GET', path: '/v1/sessions/{id}/stream' },
  { method: 'POST', path: '/v1/sessions/{id}/conclusion' },
  { method: 'POST', path: '/v1/sessions/{id}/abandon' },
  { method: 'POST', path: '/v1/sessions/{id}/close' },
  { method: 'GET', path: '/v1/sessions/{id}/fix-draft' },
  { method: 'GET', path: '/v1/fix-records/{id}' },
  { method: 'PATCH', path: '/v1/fix-records/{id}' },
  { method: 'GET', path: '/v1/documents', query: ['limit'] },
  { method: 'GET', path: '/v1/library/search', query: ['q', 'equipment_model_id', 'kind'] },
  { method: 'GET', path: '/v1/library/pages/{id}' },
  { method: 'GET', path: '/v1/library/prefetch', query: ['asset_ids'] },
  { method: 'POST', path: '/v1/uploads' },
  { method: 'POST', path: '/v1/sync' },
];

const empty = z.unknown();

export function startSignIn(api: ApiClient, email: string, deviceProof: string | null) {
  return api.request('POST', '/v1/auth/email/start', {
    body: deviceProof ? { email, device_proof: deviceProof } : { email },
    anonymous: true,
    schema: empty,
  });
}

export function verifySignIn(api: ApiClient, email: string, code: string, deviceProof: string | null) {
  const body: Record<string, string> = { email, code, client: 'mobile' };
  if (deviceProof) {
    body.device_proof = deviceProof;
  }
  return api.post('/v1/auth/email/verify', body, VerifyResponseSchema, { anonymous: true });
}

export const signOut = (api: ApiClient) => api.revokeSession('/v1/auth/sign-out');
export const getMe = (api: ApiClient) => api.get('/v1/me', MeSchema);
export const listDevices = (api: ApiClient, signal?: AbortSignal) =>
  api.get('/v1/auth/sessions', z.object({ items: z.array(AuthSessionSchema) }), { signal });
export const revokeDevice = (api: ApiClient, id: string) =>
  api.request('DELETE', `/v1/auth/sessions/${id}`, { schema: empty });

export const listSites = (api: ApiClient, q?: string, cursor?: string | null, signal?: AbortSignal) =>
  api.get('/v1/sites', pageOf(SiteSchema), { query: { q, cursor, limit: 50 }, signal });
export const listAssets = (api: ApiClient, query: { site_id?: string; q?: string; cursor?: string | null }, signal?: AbortSignal) =>
  api.get('/v1/assets', pageOf(AssetSchema), { query: { ...query, limit: 50 }, signal });
export const findUnit = (api: ApiClient, manufacturer: string, serial: string, signal: AbortSignal) =>
  api.get('/v1/assets', pageOf(AssetSchema), { query: { manufacturer, serial, limit: 1 }, signal, timeoutMs: 3_500 });
export const getAsset = (api: ApiClient, id: string, signal?: AbortSignal) => api.get(`/v1/assets/${id}`, AssetDetailSchema, { signal });
export const identifyAsset = (api: ApiClient, photoKey: string, siteId?: string, signal?: AbortSignal) =>
  api.post('/v1/assets/identify', siteId ? { photo_key: photoKey, site_id: siteId } : { photo_key: photoKey }, AssetIdentificationSchema, {
    timeoutMs: 30_000, signal,
  });
export const searchModels = (api: ApiClient, q: string, signal: AbortSignal) =>
  api.get('/v1/equipment-models', pageOf(EquipmentModelSchema), { query: { q }, signal });

type JobListQuery = { assigned: 'me' | 'anyone'; cursor?: string | null; q?: string; view?: 'day' | 'history' };
export const listJobs = (api: ApiClient, query: JobListQuery, signal?: AbortSignal) =>
  api.get('/v1/jobs', pageOf(WorkdayJobSchema), { query: { ...query, include: 'details', limit: 50 }, signal });
export const getJob = (api: ApiClient, id: string, signal?: AbortSignal) => api.get(`/v1/jobs/${id}`, JobDetailSchema, { signal });

export const getSession = (api: ApiClient, id: string, signal?: AbortSignal) =>
  api.get(`/v1/sessions/${id}`, SessionWithEventsSchema, { signal });
export const transcribeSymptom = (api: ApiClient, job: string, asset: string, key: string, signal: AbortSignal) =>
  api.post(`/v1/jobs/${job}/symptom-transcript`, { expected_asset_id: asset, audio_key: key },
    z.object({ text: z.string().trim().min(1), confidence: z.number().min(0).max(1) }), { signal });
export const startSession = (
  api: ApiClient,
  body: { id: string; job_id: string; expected_asset_id: string; symptom: string; source: 'typed' | 'voice'; audio_key?: string; photo_keys?: string[] },
  signal?: AbortSignal,
) => api.post('/v1/sessions', body, SessionPositionSchema, { timeoutMs: 30_000, signal, retryBriefRefusal: true });

export async function getFixDraft(api: ApiClient, sessionId: string): Promise<{ draft: FixRecordDraft; fallback: boolean }> {
  const response = await api.request('GET', `/v1/sessions/${sessionId}/fix-draft`, { schema: FixRecordDraftSchema, timeoutMs: 30_000 });
  return { draft: response.data, fallback: response.headers.get('X-DuctDelta-Draft') === 'fallback' };
}

export const getFixRecord = (api: ApiClient, id: string, signal?: AbortSignal) => api.get(`/v1/fix-records/${id}`, FixRecordSchema, { signal });
export const updateFixRecord = (api: ApiClient, id: string, version: number, idempotencyKey: string, body: Pick<FixRecordInput, 'root_cause' | 'action' | 'notes' | 'fault_codes' | 'parts_used' | 'refrigerant'>) =>
  api.request('PATCH', `/v1/fix-records/${id}`, {
    body, ifMatch: version, idempotencyKey, schema: FixRecordSchema, retryBriefRefusal: true,
  }).then(({ data }) => data);

export async function hasCompanyManuals(api: ApiClient, signal: AbortSignal) {
  const page = await api.get('/v1/documents', z.object({ items: z.array(z.object({ id: z.string() })) }), {
    query: { limit: 1 }, signal,
  });
  return page.items.length > 0;
}

export const searchLibrary = (api: ApiClient, q: string, equipmentModelId: string | undefined, kind: Page['kind'] | null, signal: AbortSignal) =>
  api.get('/v1/library/search', LibrarySearchSchema.refine(result => result.equipment_model_id === equipmentModelId), {
    query: { q, equipment_model_id: equipmentModelId, kind }, signal,
  });
export const getPage = (api: ApiClient, id: string, signal?: AbortSignal) => api.get(`/v1/library/pages/${id}`, PageSchema, { signal });
export const prefetchLibrary = (api: ApiClient, assetIds: string[], signal?: AbortSignal) =>
  api.get('/v1/library/prefetch', PrefetchSchema, { query: { asset_ids: assetIds.join(',') }, signal, timeoutMs: 60_000 });

export const createUpload = (
  api: ApiClient, body: { kind: 'photo' | 'audio'; content_type: string; bytes: number },
  options?: { signal?: AbortSignal; retryBriefRefusal?: boolean },
) => api.post('/v1/uploads', body, UploadSlotSchema, options);

export { SessionPositionSchema };
