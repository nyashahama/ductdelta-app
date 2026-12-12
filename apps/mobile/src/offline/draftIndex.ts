import { z } from 'zod';

import { ownsData, type LocalStore } from './database';
import { currentUnit, savedLocations } from './locations';
import { draftPrefix, workOwner } from './workOwner';

type Target = { kind: 'new' } | { kind: 'site' | 'reading' | 'job-repair'; id: string }
  | { kind: 'session-repair'; id: string; manual: boolean };

export type DraftSummary = {
  key: string;
  target: Target | null;
  site: string | null;
  reference: string | null;
  step: number | null;
};

type Draft = {
  key: string; valid: number; proposal: number | null; step: number | null;
  site: string | null; siteId: string | null; version: number | null;
};

function destination(draft: Draft): Target | null {
  if (!draft.valid) return null;
  if (draft.key === 'new-job') return { kind: 'new' };
  const pieces = draft.key.split(':');
  const id = pieces.pop();
  if (!id || !z.string().uuid().safeParse(id).success) return null;
  if (!pieces.length) return { kind: 'reading', id };
  switch (pieces.join(':')) {
    case 'site': return { kind: 'site', id };
    case 'repair:job': return { kind: 'job-repair', id };
    case 'repair:session': return { kind: 'session-repair', id, manual: draft.proposal === null };
    default: return null;
  }
}

/** A reading stays recoverable until its receipt. While the answer or skip
 * is in the outbox, only that change should be counted and reviewed. */
export function unfinishedDrafts(userId: string) {
  const prefix = draftPrefix(userId);
  const sql = `
    SELECT key, body FROM (
      SELECT substr(key, length(?) + 1) AS key,
             CASE WHEN json_valid(value) THEN value END AS body
        FROM sync_meta WHERE key GLOB ?
    ) AS d
    WHERE instr(d.key, ':') > 0 OR d.key = 'new-job' OR NOT EXISTS (
      SELECT 1 FROM outbox_mutations AS m
       WHERE m.user_id = ? AND m.resource_id = d.key
         AND m.method = 'POST' AND m.path = '/v1/sessions/' || d.key || '/events'
         AND CASE WHEN json_valid(m.body_json) THEN
               json_extract(m.body_json, '$.kind') IN ('reading', 'skip')
               AND json_extract(m.body_json, '$.payload.for_card_seq') = json_extract(d.body, '$.cardSeq')
             END
    )`;
  return { sql, params: [prefix, prefix + '*', workOwner(userId)] };
}

/** Keep measurements and form contents out of the directory. Read drafts
 * and their display labels under one owner check, including after expiry. */
export function readDraftIndex(store: LocalStore, userId: string): Promise<DraftSummary[]> {
  return store.write(async db => {
    if (!await ownsData(db, userId)) return [];
    const { sql, params } = unfinishedDrafts(userId);
    const drafts = await db.getAllAsync<Draft>(`
      WITH drafts AS (${sql})
      SELECT key, json_type(body) = 'object' AS valid,
             json_extract(body, '$.proposal') AS proposal, json_extract(body, '$.stepNumber') AS step,
             coalesce(json_extract(body, '$.site.name'), json_extract(body, '$.name')) AS site,
             coalesce(json_extract(body, '$.site.id'), json_extract(body, '$.id')) AS siteId,
             coalesce(json_extract(body, '$.site.version'), json_extract(body, '$.version')) AS version
        FROM drafts ORDER BY key`, params);
    if (!drafts.length) return [];
    const locations = await savedLocations(db);
    type Job = { id: string; session: string | null; unit: string | null; reference: string | null };
    const jobs = await db.getAllAsync<Job>(`
      SELECT id, json_extract(payload_json, '$.external_ref') AS reference,
             json_extract(payload_json, '$.asset_id') AS unit,
             CASE WHEN json_extract(payload_json, '$.session.job_id') = id
                  THEN json_extract(payload_json, '$.session.id') END AS session
        FROM cached_jobs
       WHERE json_extract(payload_json, '$.assigned_to') = ?
         AND json_extract(payload_json, '$.status') IN ('open', 'in_progress')
      UNION ALL
      SELECT resource_id, NULL, NULL, NULL FROM outbox_mutations AS local
       WHERE local.user_id = ? AND method = 'POST' AND path = '/v1/jobs'
         AND NOT EXISTS (SELECT 1 FROM cached_jobs WHERE id = local.resource_id)`, [userId, workOwner(userId)]);
    const byJob = new Map(jobs.map(job => [job.id, job]));
    const bySession = new Map(jobs.map(job => [job.session, job]));

    return drafts.map(draft => {
      const target = destination(draft);
      const job = !target || target.kind === 'new' ? undefined
        : target.kind === 'reading' || target.kind === 'session-repair'
          ? bySession.get(target.id) : byJob.get(target.id);
      const unit = job?.unit ? locations.units.get(job.unit) : undefined;
      let site = unit ? currentUnit(unit, locations).site_name ?? null : null;
      if (target?.kind === 'new' || (target?.kind === 'site' && job)) {
        const saved = draft.siteId ? locations.byId.get(draft.siteId) : undefined;
        site = saved && saved.version > (draft.version ?? 0) ? saved.name : draft.site;
      }
      return {
        key: draft.key, target, site: typeof site === 'string' ? site : null,
        reference: job?.reference ?? null,
        step: target?.kind === 'reading' && Number.isInteger(draft.step) ? draft.step : null,
      };
    });
  });
}
