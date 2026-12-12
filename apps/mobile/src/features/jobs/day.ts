import type { JobDetail } from '@/api/schemas';

import { equipmentName, jobStatusLook } from '@/ui/format';

import type { JobListItem } from './queuedJobs';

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

export function nextVisit(jobs: JobListItem[]) {
  return jobs.find(job => job.status === 'open' && !job.pending && job.local !== 'rejected');
}

// Keep the full customer report on the job. A list item also announces this
// shorter version, so a voice reader can get to the next job quickly.
export function issuePreview(issue?: string | null): string {
  const text = issue?.trim().replace(/\s+/g, ' ') ?? '';
  if (text.length <= 96) return text;
  const characters = Array.from(text);
  return characters.length > 96 ? characters.slice(0, 95).join('').trimEnd() + '…' : text;
}

export function jobLabel(job: JobListItem, detail?: JobDetail) {
  const unit = job.pendingAsset ?? detail?.asset ?? job.asset;
  const site = unit?.site_name ?? job.draftSite;
  const fault = issuePreview(job.reported_fault);
  const title = site || fault || equipmentName(unit) || job.external_ref || 'New job';
  const equipment = equipmentName(unit);
  const subtitle = (site && fault) || (equipment !== title && equipment) || (job.asset_id || unit ? 'Equipment linked' : 'Unit not identified');
  const state = job.local === 'rejected' ? 'Not accepted' :
    job.pending === 'abandon' ? 'Ending diagnosis · Waiting to send' :
    job.pending === 'cancel' ? 'Cancelling · Waiting to send' : job.pending ? 'Closing · Waiting to send' :
    job.refusedReport ? 'Report needs review' : job.hasRepairDraft ? 'Repair draft' :
    job.local || job.pendingAsset ? 'Waiting to send' : job.status !== 'open' ? jobStatusLook(job.status).label : null;
  return { title, subtitle, state, site };
}
