import { useSignedIn } from '@/auth/session';
import { useSiteDrafts } from '@/features/assets/siteDraft';
import { jobRepairContext } from '@/features/fix/repairDraftStore';
import { useSavedVisits } from '@/features/jobs/useSavedVisits';
import { commonText } from '@/messages';
import { refusedNameplate } from '@/offline/duplicateUnit';
import { reviewUnit, type UnitReplacement } from '@/offline/replaceUnit';
import { parseBody, type OutboxRow } from '@/offline/outbox';
import { refusedCheck } from '@/offline/repairCheck';
import { useWorkTime } from '@/ui/useWorkTime';
import { distinctVisitTimes } from '@/ui/workTime';

import { describeMutation, refusedPhoto, type MutationLabel } from './describeMutation';

export type DisplayChange = {
  row: OutboxRow;
  label: MutationLabel;
  site?: string;
  savedAt?: string;
  unit?: UnitReplacement;
  nameplate?: boolean;
  heldSerial?: string;
  photo?: 'step' | 'visit';
};

function visitEvent(row: OutboxRow) {
  const code = row.last_status_code;
  if (code === 401 || code === 403 || code === 410 || (code === 404 && !row.last_error?.startsWith('upload_not_found:'))) return false;
  return row.method === 'POST' && !!row.resource_id && row.path === `/v1/sessions/${row.resource_id}/events` && parseBody(row).id === row.id;
}

function visitKey(row: OutboxRow) {
  if (visitEvent(row)) return 'session:' + row.resource_id;
  const check = refusedCheck(row);
  if (!check) return;
  const { body } = check;
  return 'expected_asset_id' in body && 'expected_fix_count' in body
    ? JSON.stringify([row.resource_id, body.expected_asset_id, body.expected_fix_count])
    : 'session:' + row.resource_id;
}

function useVisitNames(rows: OutboxRow[]) {
  const { user } = useSignedIn();
  const keys = new Set(rows.map(visitKey).filter(key => key !== undefined));
  const visits = useSavedVisits('me', keys.size > 0);
  const names = new Map<string, string | undefined>();
  if (!keys.size || visits.isError || !visits.data) return names;
  for (const job of visits.data) {
    const { session, asset } = job;
    if (job.assigned_to !== user.id || !asset?.id || asset.id !== job.asset_id ||
        (job.status !== 'open' && job.status !== 'in_progress')) continue;
    const guided = session?.status === 'active' || session?.status === 'concluded';
    if (guided && (session.job_id !== job.id || job.status !== 'in_progress')) continue;
    const key = guided ? 'session:' + session.id
      : JSON.stringify([job.id, asset.id, jobRepairContext(job, asset.id).fixCount]);
    if (!keys.has(key)) continue;
    const serial = asset.serial?.trim();
    const order = job.external_ref?.trim();
    const site = [asset.site_name?.trim(), serial && commonText.serialShort(serial)].filter(Boolean).join(' · ');
    // Ambiguous session links must never identify another visit.
    const label = site || (order && commonText.workOrder(order));
    names.set(key, names.has(key) ? undefined : label);
  }
  return names;
}

export function isNewJob(row: OutboxRow) {
  return row.method === 'POST' && row.path === '/v1/jobs';
}

/** Only expand the save time when two summaries in the same list look alike.
 * Queue order, not the current review order, breaks a tie on the phone clock. */
export function useDisplayChanges(rows: OutboxRow[]): DisplayChange[] {
  const { dateTime } = useWorkTime();
  const sites = useSiteDrafts(rows.some(isNewJob));
  const visits = useVisitNames(rows);
  const counts = new Map<string, number>();
  const setups = new Map<string, Pick<DisplayChange, 'unit' | 'nameplate' | 'heldSerial'> & { detail?: string }>();
  const conflicts = new Map<string, OutboxRow[]>();
  for (const row of rows) {
    if (row.path === '/v1/assets' && row.status === 'needs_attention') conflicts.set(row.resource_id, []);
  }
  for (const row of rows) conflicts.get(row.resource_id)?.push(row);
  for (const [jobId, changes] of conflicts) {
    const pair = reviewUnit(jobId, changes) ?? refusedNameplate(jobId, changes);
    if (!pair) continue;
    const { manufacturer_text, model_text, serial } = pair.entered;
    const detail = [manufacturer_text, model_text].join(' ') + (serial ? ' · ' + commonText.serialShort(serial) : '');
    const change = { detail, unit: pair.ids, nameplate: 'expired' in pair };
    setups.set(pair.create.id, change);
    setups.set(pair.link.id, change);
    if ('fix' in pair && pair.fix) setups.set(pair.ids.report, { heldSerial: pair.entered.serial });
  }
  const changes = rows.map(row => {
    const label = describeMutation(row);
    const { detail, unit, heldSerial, nameplate } = setups.get(row.id) ?? {};
    if (detail) label.detail = detail;
    // A site stays local until the technician links the unit. Never attach
    // it to a different job, or copy its address into a queue summary.
    const visit = visitKey(row);
    const site = isNewJob(row) && !sites.isError && row.resource_id && parseBody(row).id === row.resource_id
      ? sites.data?.[row.resource_id]?.name : visit ? visits.get(visit) : undefined;
    const group = JSON.stringify([label.title, site?.toLowerCase(), label.detail?.replace(/\s+/g, ' ').toLowerCase()]);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    return { row, label, site, group, unit, heldSerial, nameplate };
  });
  const times = distinctVisitTimes(changes.flatMap(({ row, group }) =>
    counts.get(group) === 1 ? [] : [{ id: row.id, at: row.created_at, sequence: row.seq, group }]
  ), dateTime);
  return changes.map(({ row, label, site, unit, heldSerial, nameplate }) => ({ row, label, site, unit, heldSerial, nameplate, photo: refusedPhoto(row), savedAt: times.get(row.id) }));
}
