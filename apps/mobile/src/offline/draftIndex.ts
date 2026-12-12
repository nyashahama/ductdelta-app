import { z } from 'zod';

import { savedRepair } from '@/features/fix/repairDraftStore';
import { savedReading } from '@/features/session/readingDraftStore';

import { ownsData, type LocalStore } from './database';
import { currentUnit, savedLocations } from './locations';
import { newJobDraftSchema, readSiteChoice, type SiteChoice } from './siteDrafts';
import { unfinishedDrafts } from './unfinishedDrafts';
import { workOwner } from './workOwner';

type Target = { kind: 'new' } | { kind: 'site' | 'job-repair'; id: string }
  | { kind: 'reading'; id: string; cardSeq: number }
  | { kind: 'session-repair'; id: string; manual: boolean };

export type DraftSummary = {
  key: string;
  target: Target | null;
  site: string | null;
  reference: string | null;
  step: number | null;
};

type Draft = { key: string; body: string | null };
type Destination = { target: Target; site?: SiteChoice | null; step?: number };

// A damaged entry stays on the phone. Use the same validation as its editor,
// then return only the fields needed to recognise the visit.
function destination({ key, body }: Draft): Destination | null {
  if (!body) return null;
  if (key === 'new-job') {
    const draft = newJobDraftSchema.safeParse(JSON.parse(body));
    return draft.success ? { target: { kind: 'new' }, site: draft.data.site } : null;
  }
  const pieces = key.split(':');
  const id = pieces.pop();
  if (!id || !z.string().uuid().safeParse(id).success) return null;
  if (!pieces.length || pieces[0] === 'reading') {
    const draft = savedReading.safeParse(JSON.parse(body));
    if (!draft.success) return null;
    const { cardSeq, stepNumber } = draft.data;
    if (key !== id && key !== `reading:${cardSeq}:${id}`) return null;
    return { target: { kind: 'reading', id, cardSeq }, step: stepNumber };
  }
  if (key === `site:${id}`) {
    const site = readSiteChoice(body);
    return site ? { target: { kind: 'site', id }, site } : null;
  }
  const repair = savedRepair.safeParse(JSON.parse(body));
  if (!repair.success) return null;
  if (key === `repair:job:${id}`) return { target: { kind: 'job-repair', id } };
  if (key === `repair:session:${id}`) return { target: { kind: 'session-repair', id, manual: repair.data.proposal === null } };
  return null;
}

function draftOrder(left: DraftSummary, right: DraftSummary) {
  const a = left.target?.kind === 'reading' ? left.target : null;
  const b = right.target?.kind === 'reading' ? right.target : null;
  if (a && b && a.id === b.id) return a.cardSeq - b.cardSeq;
  return (a?.id ?? left.key).localeCompare(b?.id ?? right.key);
}

/** Keep measurements and form contents out of the directory. Read drafts
 * and their display labels under one owner check, including after expiry. */
export function readDraftIndex(store: LocalStore, userId: string): Promise<DraftSummary[]> {
  return store.write(async db => {
    if (!await ownsData(db, userId)) return [];
    const { sql, params } = unfinishedDrafts(userId);
    const drafts = await db.getAllAsync<Draft>(sql, params);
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
      const entry = destination(draft);
      const target = entry?.target ?? null;
      const job = !target || target.kind === 'new' ? undefined
        : target.kind === 'reading' || target.kind === 'session-repair'
          ? bySession.get(target.id) : byJob.get(target.id);
      const unit = job?.unit ? locations.units.get(job.unit) : undefined;
      let site = unit ? currentUnit(unit, locations).site_name ?? null : null;
      const choice = entry?.site;
      if (choice && (target?.kind === 'new' || (target?.kind === 'site' && job))) {
        const saved = choice.kind === 'existing' ? locations.byId.get(choice.id) : undefined;
        site = saved && choice.kind === 'existing' && saved.version > (choice.version ?? 0) ? saved.name : choice.name;
      }
      return {
        key: draft.key, target, site: typeof site === 'string' ? site : null,
        reference: job?.reference ?? null,
        step: entry?.step ?? null,
      };
    }).sort(draftOrder);
  });
}
