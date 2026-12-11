import type { Job, JobDetail } from '@/api/schemas';

import type { JobListItem } from './queries';

export function distinctJobs(pages: { items: Job[] }[]) {
  const unique = new Map<string, Job>();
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
