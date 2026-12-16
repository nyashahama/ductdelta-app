import { router } from 'expo-router';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

import { recordUnavailable } from '@/api/errors';
import { useSignedIn } from '@/auth/session';
import { useSiteDrafts } from '@/features/assets/siteDraft';
import { sessionDraftRoute, useRepairIndex } from '@/features/fix/repairIndex';
import { queuedEvents } from '@/features/session/events';
import { deriveSession } from '@/features/session/model';
import { useMissingStep, useSessionQuery } from '@/features/session/useSessionLive';
import { commonText, syncText } from '@/messages';
import { useOutboxRows } from '@/offline/useOutbox';
import { useWorkTime } from '@/ui/useWorkTime';

import { resumeTarget, workday } from './day';
import { hasPendingAbandon, hasPendingClose, refusedReport, reportCorrection } from './jobView';
import { useJobDetails, useJobs, useDayManuals, useMergedJobs } from './queries';

function useDayData() {
  const { isToday } = useWorkTime();
  const { user } = useSignedIn();
  const [scope, setScope] = useState<'me' | 'anyone'>('me');
  const [overview, setOverview] = useState(false);
  const canSeeAll = user.role !== 'tech';
  const jobs = useJobs(canSeeAll ? scope : 'me');
  const { rows, loaded, failed, retry } = useOutboxRows();
  const sites = useSiteDrafts();
  const repairs = useRepairIndex();
  const merged = useMergedJobs(jobs.data?.items, rows);
  const { upcoming: scheduled, history } = workday(merged);
  const preview = [...scheduled.slice(0, 25), ...history.slice(0, 5)].filter(j => !j.local);
  const queries = useJobDetails(preview);
  const details = new Map(queries.map((q, i) => [preview[i]!.id, q.data]));
  useDayManuals(jobs.isPending ? [] : queries.map(q => q.data?.asset));
  // A detailed page can resume a visit beyond the prefetch window without
  // mounting a separate query for every job on the phone.
  for (const job of merged) {
    if (job.fix_record_ids && !details.has(job.id)) details.set(job.id, job);
  }
  const upcoming = scheduled.map(job => {
    const detail = details.get(job.id);
    const draft = !job.asset_id && !job.pendingAsset ? sites.data?.[job.id] : undefined;
    const session = detail?.session;
    const active = session?.status === 'active' || session?.status === 'concluded';
    const mine = job.local || (job.assigned_to === user.id && (!detail || detail.assigned_to === user.id));
    const hasRepairDraft = !!mine && !!(active ? repairs?.session[session.id] : repairs?.job[job.id]);
    const item = { ...job, draftSite: draft?.name, draftAddress: draft?.address, hasRepairDraft, refusedReport: refusedReport(detail ?? job, rows) };
    if (detail && hasPendingAbandon(detail, rows)) return { ...item, pending: 'abandon' as const };
    return detail && hasPendingClose(detail, rows) ? { ...item, pending: 'close' as const } : item;
  });
  const active = upcoming.find(job => resumeTarget(job, details.get(job.id), user.id)?.kind === 'session');
  const last = history.find(job => job.status === 'closed' && job.assigned_to === user.id);
  const recent = last?.closed_at && isToday(last.closed_at) ? last : undefined;
  // A queued close can change which visit is current. Do not advertise a
  // previous service report while the phone is still checking that queue.
  const current = loaded && !failed ? active ?? recent : undefined;
  const detail = current && details.get(current.id);
  const candidate = current && resumeTarget(current, detail, user.id);
  const sessionId = candidate?.kind === 'session' ? candidate.id : undefined;
  // Share one visit read across Day, its overview and both tab shortcuts.
  const visit = useSessionQuery(sessionId);
  const missingStep = useMissingStep(visit, detail?.session);
  const data = visit.data;
  const session = useMemo(() => {
    if (missingStep || !data || data.id !== sessionId || data.job_id !== current?.id) return deriveSession([]);
    return deriveSession([...data.events, ...queuedEvents(rows, sessionId, data.events)], data.status);
  }, [current?.id, data, rows, sessionId, missingStep]);
  const blocked = sessionId && (recordUnavailable(visit.error) || session.position === 'closed' ||
    (data && (data.id !== sessionId || data.job_id !== current?.id)));
  const target = blocked ? null : candidate;
  const repair = target?.kind === 'session' && !missingStep && !current?.refusedReport ? sessionDraftRoute(repairs, target.id) : null;
  const correction = target?.kind === 'session' && detail ? reportCorrection(detail, rows) : null;
  const review = correction ? syncText.openUnsentReport
    : missingStep ? commonText.updateVisit
      : session.position === 'concluded' ? (session.accepted ? commonText.reviewRepair : commonText.reviewConclusion) : null;
  function resume() {
    if (correction) router.push(correction);
    else if (repair) router.push(repair);
    else if (target?.kind === 'session' && session.accepted) router.push({ pathname: '/session/[id]/close', params: { id: target.id } });
    else if (target?.kind === 'session') router.push({ pathname: '/session/[id]', params: { id: target.id } });
    else if (target?.kind === 'report') router.push({ pathname: '/fix/[id]', params: { id: target.id } });
    else if (current) router.push({ pathname: '/job/[id]', params: { id: current.id } });
  }
  return { jobs, repair, visit, session, missingStep, review, failed, retry, upcoming, history, details, current, detail, target, correction, resume, scope, setScope, canSeeAll, overview, setOverview };
}

const Context = createContext<ReturnType<typeof useDayData> | null>(null);

export function WorkdayProvider({ children }: { children: ReactNode }) {
  const value = useDayData();
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWorkday() {
  const day = useContext(Context);
  if (!day) throw new Error('WorkdayProvider is required');
  return day;
}
