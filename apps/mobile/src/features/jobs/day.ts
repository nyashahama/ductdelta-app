import type { JobDetail } from '@/api/schemas';

import { commonText, jobText, statusText, syncText } from '@/messages';
import { equipmentName, jobStatusLook } from '@/ui/format';
import { distinctVisitTimes, type workTime } from '@/ui/workTime';

import type { JobListItem } from './queuedJobs';

export function assignmentLabel(job: JobDetail, viewer?: string, detail?: JobDetail) {
  const current = detail && detail.id === job.id && detail.version > job.version ? detail : job;
  if (!current.assigned_to) return null;
  if (current.assigned_to === viewer) return jobText.ownJob;
  const person = current.assignee;
  if (!person || person.id !== current.assigned_to || !person.name.trim()) return jobText.otherJob;
  return jobText.assignedName(person.name, person.active);
}

export function distinctJobs(pages: { items: JobDetail[] }[]) {
  const unique = new Map<string, JobDetail>();
  for (const page of pages) {
    for (const job of page.items) {
      if (!unique.has(job.id)) unique.set(job.id, job);
    }
  }
  return [...unique.values()];
}

export function workday(jobs: JobListItem[]) {
  const active: JobListItem[] = [];
  const open: JobListItem[] = [];
  const history: JobListItem[] = [];
  for (const job of jobs) {
    if (job.pending || job.status === 'open') open.push(job);
    else if (job.status === 'in_progress') active.push(job);
    else history.push(job);
  }
  history.sort((a, b) => Date.parse(b.closed_at ?? b.opened_at) - Date.parse(a.closed_at ?? a.opened_at));
  return { upcoming: [...active, ...open], history };
}

/** Never offer an earlier session from cached details once the job has ended. */
export function resumeTarget(job: JobListItem, detail: JobDetail | undefined, userId: string) {
  if (job.pending || !detail || job.id !== detail.id || job.status !== detail.status) return null;
  if (job.status === 'closed' && detail.fix_record_id) {
    return { kind: 'report', id: detail.fix_record_id } as const;
  }
  if (job.assigned_to !== userId || detail.assigned_to !== userId) return null;
  const session = detail.session;
  if (job.status === 'in_progress' && session?.job_id === job.id && (session.status === 'active' || session.status === 'concluded')) {
    return { kind: 'session', id: session.id } as const;
  }
  return null;
}

// Keep the full customer report on the job. A list item also announces this
// shorter version, so a voice reader can get to the next job quickly.
export function issuePreview(issue?: string | null): string {
  const text = issue?.trim().replace(/\s+/g, ' ') ?? '';
  if (text.length <= 96) return text;
  const characters = Array.from(text);
  return characters.length > 96 ? characters.slice(0, 95).join('').trimEnd() + '…' : text;
}

export function visitEquipment(job: JobListItem, detail?: JobDetail) {
  if (job.pendingAsset) return job.pendingAsset;
  if (!detail || detail.id !== job.id || detail.version < job.version) return job.asset;
  return detail.asset ?? (detail.asset_id === job.asset_id ? job.asset : undefined);
}

export function jobLabel(job: JobListItem, detail?: JobDetail, online = false) {
  const unit = visitEquipment(job, detail);
  const site = unit?.site_name ?? job.draftSite;
  const fault = issuePreview(job.reported_fault);
  const title = site || fault || equipmentName(unit) || job.external_ref || commonText.newJob;
  const equipment = equipmentName(unit);
  const subtitle = (site && fault) || (equipment !== title && equipment) || (job.asset_id || unit ? jobText.linked : jobText.unidentified);
  return { title, subtitle, state: changeLabel(job, online), site };
}

export function visitShortcutTitle(job: JobListItem, detail?: JobDetail) {
  const order = job.external_ref?.trim();
  const { title } = jobLabel(job, detail);
  return order && order !== title ? `${order} · ${title}` : title;
}

type VisitClock = Pick<ReturnType<typeof workTime>, 'dateTime' | 'shortDate'>;

function visitGroups(jobs: JobListItem[], keyFor: (job: JobListItem) => string) {
  const groups = new Map<string, JobListItem[]>();
  for (const job of jobs) {
    const key = keyFor(job).trim().toLowerCase().replace(/\s+/g, ' ');
    const group = groups.get(key);
    if (group) group.push(job);
    else groups.set(key, [job]);
  }
  return groups.values();
}

/** Search already lists the unit, work order and day. Add the time only
 * when the technician could still mistake one call for another. */
export function searchVisitDates(jobs: JobListItem[], clock: VisitClock) {
  const dates = new Map<string, string>();
  const groups = visitGroups(jobs, job => {
    const unit = visitEquipment(job);
    const date = clock.shortDate(job.closed_at ?? job.opened_at);
    dates.set(job.id, date);
    return JSON.stringify([job.status, date, jobLabel(job).title, unit?.serial,
      unit?.site_address || job.draftAddress, job.external_ref]);
  });
  for (const group of groups) {
    if (group.length < 2) continue;
    const times = distinctVisitTimes(group.map(job => ({ id: job.id, at: job.closed_at ?? job.opened_at })), clock.dateTime);
    for (const job of group) {
      const label = job.closed_at ? jobStatusLook(job.status).label : commonText.openedLabel;
      dates.set(job.id, label + ' ' + times.get(job.id));
    }
  }
  return dates;
}

/** Day identifies every unit. History adds context for duplicate headings. */
export function visitReferences(
  jobs: JobListItem[], clock: VisitClock,
  { details, separateLines, day }: { day?: boolean; details?: ReadonlyMap<string, JobDetail | undefined>; separateLines?: boolean } = {},
) {
  const separator = separateLines ? '\n' : ' · ';
  const groups = visitGroups(jobs, job => {
    const title = jobLabel(job, details?.get(job.id)).title;
    return job.closed_at ? `${clock.shortDate(job.closed_at)} · ${title}` : title;
  });

  const result = new Map<string, string>();
  for (const group of groups) {
    if (!day && group.length < 2) continue;
    const units = visitGroups(group, job => {
      const unit = visitEquipment(job, details?.get(job.id));
      const order = job.external_ref?.trim();
      const address = (unit ? unit.site_address : job.draftAddress)?.trim();
      const serial = unit?.serial?.trim();
      const equipment = day && equipmentName(unit);
      const reference = [order && commonText.workOrder(order), address, equipment, serial && commonText.serialShort(serial)].filter(Boolean).join(separator);
      if (reference) result.set(job.id, reference);
      return reference;
    });
    if (group.length < 2) continue;
    for (const visits of units) {
      if (visits.length === 1 && result.get(visits[0]!.id)) continue;
      const times = distinctVisitTimes(visits.map(job => ({ id: job.id, at: job.opened_at })), clock.dateTime);
      for (const [id, time] of times) {
        result.set(id, [result.get(id), commonText.opened(time)].filter(Boolean).join('\n'));
      }
    }
  }
  return result;
}

function changeLabel(job: JobListItem, online: boolean) {
  if (job.local === 'rejected') return statusText.rejected;
  if (job.pending) {
    const operation = job.pending === 'abandon' ? statusText.ending : job.pending === 'cancel' ? statusText.cancelling : statusText.closing;
    return online ? operation : syncText.waitingOperation(operation);
  }
  if (job.refusedReport) return statusText.reportReview;
  if (job.hasRepairDraft) return commonText.repairDraft;
  if (job.local || job.pendingAsset) return online ? syncText.savedOnPhone : syncText.waitingToSend;
  return job.status !== 'open' ? jobStatusLook(job.status).label : null;
}
