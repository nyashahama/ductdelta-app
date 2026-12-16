import { z } from 'zod';

import { savedRepair } from '@/features/fix/repairDraftStore';
import { savedMessage } from '@/features/help/drafts';
import { savedPlan } from '@/features/jobs/followUp';
import { pendingUnits } from '@/features/jobs/jobView';
import { savedReading } from '@/features/session/readingDraftStore';

import { ownsData, type LocalStore } from './database';
import { currentUnit, savedLocations } from './locations';
import type { OutboxRow } from './outbox';
import { newJobDraftSchema, readSiteChoice, type SiteChoice } from './siteDrafts';
import { unfinishedDrafts } from './unfinishedDrafts';
import { workOwner } from './workOwner';

type Target = { kind: 'new' } | { kind: 'site'; id: string }
  | { kind: 'lead-question'; id: string }
  | { kind: 'lead-reply'; id: string }
  | { kind: 'follow-up'; id: string }
  | { kind: 'job-repair'; id: string; visit?: string; checkUnit?: true }
  | { kind: 'reading'; id: string; cardSeq: number }
  | { kind: 'session-repair'; id: string; manual: boolean };

export type DraftSummary = {
  key: string;
  target: Target | null;
  site: string | null;
  reference: string | null;
  step: number | null;
  serial: string | null;
  unitChanged: boolean;
  openedAt: string | null;
};

type Draft = { key: string; body: string | null };
type Destination = { target: Target; site?: SiteChoice | null; step?: number; repairUnit?: string | null };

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
  if (key === `follow-up:${id}`) {
    const plan = savedPlan.safeParse(JSON.parse(body));
    return plan.success ? { target: { kind: 'follow-up', id }, repairUnit: plan.data.asset } : null;
  }
  if (key === `lead-question:${id}` || key === `lead-reply:${id}`) {
    const message = savedMessage.safeParse(JSON.parse(body));
    if (!message.success) return null;
    if (pieces[0] === 'lead-question') return { target: { kind: 'lead-question', id } };
    return message.data.id === id ? { target: { kind: 'lead-reply', id } } : null;
  }
  const repair = savedRepair.safeParse(JSON.parse(body));
  if (!repair.success) return null;
  const { assetId: repairUnit, proposal } = repair.data;
  if (key === `repair:job:${id}`) return { target: { kind: 'job-repair', id }, repairUnit };
  if (key === `repair:session:${id}`) return { target: { kind: 'session-repair', id, manual: proposal === null }, repairUnit };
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
    const selections = pendingUnits(await db.getAllAsync<OutboxRow>(`
      SELECT * FROM outbox_mutations WHERE user_id = ?
       AND ((method = 'PATCH' AND path GLOB '/v1/jobs/*') OR (method = 'POST' AND path = '/v1/assets'))
       ORDER BY seq`, [workOwner(userId)]));
    type Job = { id: string; session: string | null; diagnosing: number; unit: string | null; reference: string | null; openedAt: string | null };
    const jobs = await db.getAllAsync<Job>(`
      SELECT id, json_extract(payload_json, '$.external_ref') AS reference,
             json_extract(payload_json, '$.asset_id') AS unit, json_extract(payload_json, '$.opened_at') AS openedAt,
             CASE WHEN json_extract(payload_json, '$.session.job_id') = id
                  THEN json_extract(payload_json, '$.session.id') END AS session,
             json_extract(payload_json, '$.session.status') IN ('active', 'concluded') AS diagnosing
        FROM cached_jobs
       WHERE json_extract(payload_json, '$.assigned_to') = ?
         AND json_extract(payload_json, '$.status') IN ('open', 'in_progress')
      UNION ALL
      SELECT resource_id, NULL, NULL, created_at, NULL, 0 FROM outbox_mutations AS local
       WHERE local.user_id = ? AND method = 'POST' AND path = '/v1/jobs'
         AND NOT EXISTS (SELECT 1 FROM cached_jobs WHERE id = local.resource_id)`, [userId, workOwner(userId)]);
    const byJob = new Map(jobs.map(job => [job.id, job]));
    const bySession = new Map(jobs.map(job => [job.session, job]));

    const entries = drafts.map(draft => ({ key: draft.key, entry: destination(draft) }));
    const choices = new Map<string, SiteChoice>();
    for (const { entry } of entries) {
      if (entry?.target.kind === 'site' && entry.site) choices.set(entry.target.id, entry.site);
    }
    return entries.map(({ key, entry }): DraftSummary => {
      const target = entry?.target ?? null;
      const job = !target || target.kind === 'new' || target.kind === 'lead-reply' ? undefined
        : target.kind === 'reading' || target.kind === 'session-repair' || target.kind === 'lead-question'
          ? bySession.get(target.id) : byJob.get(target.id);
      // Session drafts belong to the confirmed diagnosis. Only a standalone
      // repair can start against a selection that has not yet reached dispatch.
      const selected = job && target?.kind === 'job-repair' ? selections.get(job.id) : undefined;
      const unitId = selected?.id ?? job?.unit;
      const unitChanged = !!job && entry?.repairUnit !== undefined && entry.repairUnit !== unitId;
      const savedUnit = unitId && !unitChanged ? locations.units.get(unitId) : undefined;
      const unit = savedUnit ? currentUnit(savedUnit, locations) : unitChanged ? undefined : selected;
      let site = unit?.site_name ?? null;
      // A refused unit can leave an assigned job with a draft but no
      // equipment. Open the job first. Its close screen cannot run yet.
      const checkUnit = target?.kind === 'job-repair' && job && !unitId && !(job.session && job.diagnosing);
      const choice = checkUnit ? choices.get(job.id) : entry?.site;
      if (choice && (target?.kind === 'new' || checkUnit || (target?.kind === 'site' && job))) {
        const saved = choice.kind === 'existing' ? locations.byId.get(choice.id) : undefined;
        site = saved && choice.kind === 'existing' && saved.version > (choice.version ?? 0) ? saved.name : choice.name;
      }
      return {
        key, site: typeof site === 'string' ? site : null,
        target: checkUnit ? { ...target, checkUnit: true }
          : target?.kind === 'job-repair' && job?.session && job.diagnosing ? { ...target, visit: job.session } : target,
        reference: job?.reference ?? null, openedAt: job?.openedAt ?? null,
        serial: typeof unit?.serial === 'string' && target?.kind !== 'site' ? unit.serial.trim() || null : null,
        step: entry?.step ?? null, unitChanged,
      };
    }).sort(draftOrder);
  });
}
