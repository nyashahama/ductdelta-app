import { z } from 'zod';

import { AssetSchema } from '@/api/schemas';
import { sameUnit } from '@/features/assets/identification';

import type { OutboxRow } from './outbox';

const value = z.string().trim().min(1);
const enteredUnit = z.strictObject({
  id: value, site_id: value, manufacturer_text: value, model_text: value, serial: value,
  equipment_model_id: value.nullish(), refrigerant: z.string().nullish(), voltage: z.string().nullish(),
  nameplate_photo_key: value.nullish(),
});
const selection = z.strictObject({ asset_id: value });

/** Pair only a refused creation with the exact job selection that depended on it.
 * The review list may have moved the selected change to the top. */
export function duplicateUnit(jobId: string, rows: OutboxRow[]) {
  const [create, link, ...later] = rows.filter(r => r.resource_id === jobId).sort((a, b) => a.seq - b.seq);
  if (!jobId || !create || !link || create.status !== 'needs_attention' || link.status !== 'needs_attention' ||
      create.method !== 'POST' || create.path !== '/v1/assets' || create.last_status_code !== 409 || !create.server_current ||
      link.method !== 'PATCH' || link.path !== `/v1/jobs/${jobId}` || link.last_status_code !== 424 ||
      !link.if_match || !(link.seq > create.seq)) return null;
  try {
    const entered = enteredUnit.parse(JSON.parse(create.body_json));
    const existing = AssetSchema.parse(JSON.parse(create.server_current));
    const selected = selection.parse(JSON.parse(link.body_json));
    if (selected.asset_id !== entered.id || !existing.id || entered.id === existing.id ||
        !sameUnit(existing, entered.manufacturer_text, entered.serial)) return null;
    return { create, link, entered, existing, later };
  } catch {
    return null;
  }
}

export type DuplicateUnit = NonNullable<ReturnType<typeof duplicateUnit>>;
