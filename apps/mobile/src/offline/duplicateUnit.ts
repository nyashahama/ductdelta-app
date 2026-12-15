import { z } from 'zod';

import { AssetSchema } from '@/api/schemas';
import { sameUnit } from '@/features/assets/identification';

import type { OutboxRow } from './outbox';

const value = z.string().trim().min(1);
const enteredUnit = z.strictObject({
  id: value, site_id: value, manufacturer_text: value, model_text: value, serial: value.nullish(),
  equipment_model_id: value.nullish(), refrigerant: z.string().nullish(), voltage: z.string().nullish(),
  nameplate_photo_key: value.nullish(),
});
const selection = z.strictObject({ asset_id: value });

/** Pair only a refused creation with the exact job selection that depended on it.
 * The review list may have moved the selected change to the top. */
function refusedSelection(jobId: string, rows: OutboxRow[]) {
  const [create, link, ...later] = rows.filter(r => r.resource_id === jobId).sort((a, b) => a.seq - b.seq);
  if (!jobId || !create || !link || create.status !== 'needs_attention' || link.status !== 'needs_attention' ||
      create.method !== 'POST' || create.path !== '/v1/assets' ||
      link.method !== 'PATCH' || link.path !== `/v1/jobs/${jobId}` || link.last_status_code !== 424 ||
      !link.if_match || !(link.seq > create.seq)) return null;
  try {
    const entered = enteredUnit.parse(JSON.parse(create.body_json));
    const selected = selection.parse(JSON.parse(link.body_json));
    if (selected.asset_id !== entered.id) return null;
    return { create, link, entered, later };
  } catch {
    return null;
  }
}

/** Only a refused nameplate and the exact link held behind it can be
 * discarded together. A later repair needs its own review first. */
export function refusedNameplate(jobId: string, rows: OutboxRow[]) {
  const pair = refusedSelection(jobId, rows);
  if (!pair?.entered.nameplate_photo_key) return null;
  const { create, link, later } = pair;
  const expired = create.last_status_code === 404 && create.last_error?.startsWith('upload_not_found:');
  const missing = create.last_status_code === 410 && create.last_error?.startsWith('file_missing:');
  if (!expired && !missing) return null;
  const report = later.find(row => row.method === 'POST' && row.path === `/v1/jobs/${jobId}/close` &&
    row.status === 'needs_attention' && row.last_status_code === 424);
  return { ...pair, expired, ids: { creation: create.id, link: link.id, report: report?.id } };
}

export function duplicateUnit(jobId: string, rows: OutboxRow[]) {
  const pair = refusedSelection(jobId, rows);
  if (!pair || pair.create.last_status_code !== 409 || !pair.create.server_current || !pair.entered.serial) return null;
  const entered = { ...pair.entered, serial: pair.entered.serial };
  try {
    const existing = AssetSchema.parse(JSON.parse(pair.create.server_current));
    if (!existing.id || entered.id === existing.id ||
        !sameUnit(existing, entered.manufacturer_text, entered.serial)) return null;
    return { ...pair, entered, existing };
  } catch {
    return null;
  }
}

export type DuplicateUnit = NonNullable<ReturnType<typeof duplicateUnit>>;
