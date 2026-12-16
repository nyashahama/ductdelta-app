import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { recordUnavailable } from '@/api/errors';
import type { Asset, Session } from '@/api/schemas';
import { uuidv7 } from '@/api/ids';
import { UnitConflictReview } from '@/features/assets/UnitConflictReview';
import { AssetPicker } from '@/features/assets/AssetPicker';
import { useSiteDrafts } from '@/features/assets/siteDraft';
import { EarlierReports } from '@/features/fix/EarlierReports';
import { UnlinkedRepair } from '@/features/fix/RepairDraft';
import { earlierRepairRoute, sessionDraftRoute, useRepairIndex } from '@/features/fix/repairIndex';
import { SiteAddress } from '@/features/assets/SiteAddress';
import { assignmentLabel, issuePreview } from '@/features/jobs/day';
import { jobDiagnosis, reportCorrection } from '@/features/jobs/jobView';
import { useSavedReports } from '@/features/jobs/queries';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { useSubmit } from '@/features/jobs/useSubmit';
import { EarlierSafetyReport, EarlierVisitLogs } from '@/features/session/EarlierVisitLogs';
import { endReason } from '@/features/session/visitEvidence';
import { useMissingStep, useSessionQuery } from '@/features/session/useSessionLive';
import { SyncBanner } from '@/features/sync/SyncBanner';
import { assetText, commonText, draftText, jobText, statusText, syncText } from '@/messages';
import { ReviewChanged, reviewUnit, type UnitReplacement } from '@/offline/replaceUnit';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, Divider, IconButton, ListRow, Screen, SectionHeader, Sheet, space, Tag, Text, useToast } from '@/ui';
import { FollowUpLink } from '@/features/jobs/FollowUpLink';
import { ManualCoverage } from '@/features/jobs/ManualCoverage';
import { ManualHelp } from '@/features/library/ManualHelp';
import { equipmentName, jobStatusLook, sessionStatusLabel, visitHeading } from '@/ui/format';
import { useWorkTime } from '@/ui/useWorkTime';

export default function JobDetailScreen() {
  const { dateTime, relativeTimeInSentence } = useWorkTime();
  const { height, width, fontScale } = useWindowDimensions();
  const compact = height < 640;
  const tight = width / fontScale < 290 && height / fontScale < 510;
  const { id, fromHistory } = useLocalSearchParams<{ id: string; fromHistory?: string }>();
  const siteDraft = useSiteDrafts().data?.[id];
  const repairs = useRepairIndex();
  const { query, view, actions, blocked, rows } = useJobScreen(id);
  const linked = view?.job.session;
  const visitId = actions?.open && !view.pendingAsset && linked?.job_id === id &&
    linked.status !== 'closed' ? linked.id : undefined;
  const ended = !!visitId && linked?.status === 'abandoned';
  const visit = useSessionQuery(visitId);
  const missingStep = useMissingStep(visit, linked);
  const unavailable = !!visitId && recordUnavailable(visit.error);
  const online = useOnline();
  const saved = !online || !!view?.offlineCopy;
  const savedReports = useSavedReports(saved && !!view?.job.fix_record_id);
  const submit = useSubmit();
  const toast = useToast();
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [panel, setPanel] = useState<'manage' | 'cancel' | null>(null);
  const confirmCancel = panel === 'cancel';
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [cancelError, setCancelError] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const historicFix = fromHistory === 'true' ? view?.job.fix_record_id : null;
  useEffect(() => {
    if (historicFix) router.replace({ pathname: '/fix/[id]', params: { id: historicFix, fromHistory: 'true' } });
  }, [historicFix]);
  if (!view) {
    return (
      <>
        <Stack.Screen options={{ title: commonText.jobDetails, headerRight: undefined }} />
        {blocked}
      </>
    );
  }

  const { job, pendingAsset } = view;
  const { open } = actions;
  const asset = pendingAsset ? null : job.asset ?? null;
  const session = jobDiagnosis(job, unavailable ? undefined : visit.data, rows);
  const status = view.rejectedChange
    ? ({ label: statusText.rejected, tone: 'danger', icon: 'alert-circle-outline' } as const)
    : view.pendingCancel || view.pendingAbandon || view.pendingClose
      ? ({ label: view.pendingCancel ? statusText.cancelling : view.pendingAbandon ? statusText.ending : statusText.closing, tone: 'neutral', icon: 'clock-outline' } as const)
      : jobStatusLook(job.status);
  const ending = view.pendingClose || view.pendingAbandon || view.pendingCancel;
  const showSaved = !view.rejectedChange && (ending ? !online : view.local || !!pendingAsset);
  const unitName = equipmentName(pendingAsset ?? asset);
  const serial = (pendingAsset ?? asset)?.serial;
  const hasUnit = !!job.asset_id || !!pendingAsset;
  const address = hasUnit ? (pendingAsset ?? asset)?.site_address : siteDraft?.address;
  const activeSession = !unavailable && session && (session.status === 'active' || session.status === 'concluded') ? session : null;

  const candidate = actions.identify && !hasUnit && !view.local ? reviewUnit(id, rows) : null;
  const nameplate = actions.identify && !hasUnit ? view.refusedNameplate : undefined;
  const duplicate = candidate?.link.if_match === `"${job.version}"` ? candidate : null;

  async function chooseAsset(selected: Asset, replaceUnit?: UnitReplacement) {
    if (saving.current) return;
    saving.current = true;
    setPicking(false);
    setBusy(true);
    try {
      const mutation = uuidv7();
      const outcome = await submit({
        id: mutation,
        resourceId: job.id,
        method: 'PATCH',
        path: `/v1/jobs/${job.id}`,
        ifMatch: `"${job.version}"`,
        idempotencyKey: mutation,
        body: { asset_id: selected.id },
        unitPreview: selected,
        replaceUnit,
      });
      if (!outcome) return;
      setReviewing(null);
      if ((replaceUnit?.report || replaceUnit?.draft) && outcome.state !== 'rejected') toast(syncText.keptReport);
      if (outcome.state === 'applied') {
        toast(assetText.unitAdded);
        void query.refetch();
      } else if (outcome.state === 'rejected') {
        toast(outcome.message, 'warning');
      }
    } catch (error) {
      setReviewing(null);
      toast(error instanceof ReviewChanged ? syncText.reviewChanged : jobText.unitSaveFailed, 'warning');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function cancelJob() {
    if (saving.current) return;
    saving.current = true;
    setCancelError(false);
    setBusy(true);
    try {
      const mutation = uuidv7();
      const outcome = await submit({
        id: mutation,
        resourceId: job.id,
        method: 'POST',
        path: `/v1/jobs/${job.id}/cancel`,
        ifMatch: `"${job.version}"`,
        idempotencyKey: mutation,
        body: {},
      }, { replyWithinMs: 1500 });
      setPanel(null);
      if (!outcome || outcome.state === 'rejected') return;
      if (outcome.state === 'applied') toast(jobText.cancelled, 'success', 'next');
      if (router.canGoBack()) router.back();
      else router.replace('/');
    } catch {
      setCancelError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const place = pendingAsset?.site_name ?? asset?.site_name ?? (!hasUnit ? siteDraft?.name : null) ?? unitName;
  const visitName = place || commonText.jobDetails;
  const model = unitName !== visitName ? unitName : null;
  const savedAge = view.offlineCopy ? relativeTimeInSentence(view.offlineCopy) : null;
  const savedCopy = savedAge && tight && !online ? jobText.savedTime(savedAge, true)
    : savedAge ? commonText.showSaved(savedAge) : undefined;
  const issue = job.reported_fault?.trim();
  const preview = issuePreview(issue);
  const longIssue = !!issue && issue !== preview && (issue.length > 96 || issue.split('\n').length > 3);
  const heading = place || (longIssue ? commonText.reportedIssue : issue) || visitName;
  const headingSize = tight ? 'headline' : visitHeading(heading, (width - 80) / fontScale, compact ? 'title1' : 'display');
  function identify(mode?: 'manual') {
    router.push({
      pathname: '/job/[id]/identify',
      params: {
        id: job.id,
        ...(mode ? { mode } : {}),
      },
    });
  }

  function manualClose() {
    router.push({ pathname: '/job/[id]/close', params: { id: job.id } });
  }

  const report = activeSession && open && !missingStep ? sessionDraftRoute(repairs, activeSession.id) : null;
  const correction = open && !pendingAsset && !unavailable ? reportCorrection(job, rows) : null;
  const resume = correction ? null : report ? () => router.push(report) : actions.close && repairs?.job[id] ? manualClose : null;
  let primary: { label: string; icon: 'camera-outline' | 'play' | 'arrow-right' | 'clipboard-check-outline' | 'file-document-outline'; onPress: () => void; disabled?: boolean } | null = null;
  if (view.rejectedChange) {
    const change = view.rejectedChange;
    primary = { label: jobText.reviewUnsent, icon: 'arrow-right', onPress: () => router.push({ pathname: '/sync/attention', params: { change } }) };
  } else if (view.pendingClose || view.pendingAbandon || view.pendingCancel || pendingAsset) {
    primary = { label: syncText.viewStatus, icon: 'arrow-right', onPress: () => router.push('/sync') };
  } else if (duplicate) {
    primary = { label: syncText.reviewUnit, icon: 'arrow-right', onPress: () => setReviewing(duplicate.create.id) };
  } else if (nameplate) {
    primary = { label: jobText.reviewNameplate, icon: 'arrow-right', onPress: () => router.push({ pathname: '/sync/attention', params: { change: nameplate } }) };
  } else if (correction) {
    primary = { label: syncText.openUnsentReport, icon: 'file-document-outline', onPress: () => router.push(correction) };
  } else if (actions.identify && !hasUnit) {
    primary = { label: jobText.scanLabel, icon: 'camera-outline', onPress: () => identify() };
  } else if (visitId && !ended && !activeSession) {
    primary = { label: jobText.refresh, icon: 'arrow-right', onPress: refreshJob };
  } else if (open && activeSession && missingStep) {
    primary = { label: commonText.updateVisit, icon: 'arrow-right', onPress: () => router.push({ pathname: '/session/[id]', params: { id: activeSession.id } }) };
  } else if (open && activeSession?.accepted && !report) {
    primary = { label: commonText.reviewRepair, icon: 'clipboard-check-outline', onPress: () => router.push({ pathname: '/session/[id]/close', params: { id: activeSession.id } }) };
  } else if (open && activeSession?.status === 'concluded') {
    primary = { label: commonText.reviewConclusion, icon: 'clipboard-check-outline', onPress: () => router.push({ pathname: '/session/[id]', params: { id: activeSession.id } }) };
  } else if (open && activeSession) {
    primary = { label: commonText.resumeDiagnosis, icon: 'arrow-right', onPress: () => router.push({ pathname: '/session/[id]', params: { id: activeSession.id } }) };
  } else if (open && hasUnit) {
    primary = {
      label: online ? commonText.startDiagnosis : jobText.diagnosisOffline,
      icon: 'arrow-right',
      disabled: !online || !actions.start,
      onPress: () => router.push({ pathname: '/job/[id]/start', params: { id: job.id } }),
    };
  } else if (job.fix_record_id) {
    const fixId = job.fix_record_id;
    const available = !saved || savedReports.data?.get(fixId) === job.id;
    primary = {
      label: available ? commonText.viewFix : jobText.reconnectFix,
      disabled: !available, icon: 'file-document-outline',
      onPress: () => router.push({ pathname: '/fix/[id]', params: { id: fixId } }),
    };
  }

  function refreshJob() {
    return Promise.all([query.refetch(), visitId ? visit.refetch() : undefined]);
  }

  function pressPrimary() {
    if (!saving.current && primary && !primary.disabled) primary.onPress();
  }

  return (
    <>
      <Stack.Screen options={{
        title: visitName,
        headerRight: actions.cancel ? () => <IconButton icon="dots-horizontal" label={jobText.manage} disabled={busy}
          onPress={() => { setCancelError(false); setPanel('manage'); }} /> : undefined,
      }} />
      <Screen
        topInset={false}
        scrollLabel={jobText.information}
        onRefresh={refreshJob}
        footer={
          <>
            {resume ? (
              <>
                <Button label={commonText.resumeRepair} iconRight="file-document-outline" size="large" block disabled={busy} onPress={resume} testID="job-primary" />
                {primary && !primary.disabled && <Button label={primary.label} variant="quiet" block disabled={busy} onPress={pressPrimary} />}
              </>
            ) : (
              <>
                {primary ? <Button label={primary.label} iconRight={primary.icon} size="large" block disabled={busy || primary.disabled} onPress={pressPrimary} testID="job-primary" /> : null}
                {actions.close && !correction ? <Button label={commonText.closeManual} variant="quiet" block disabled={busy} onPress={manualClose} testID="close-without-session" /> : null}
              </>
            )}
          </>
        }
      >
        <SyncBanner refusedReport={view.refusedReport} refusedCancellation={view.refusedCancellation} savedCopy={savedCopy} />
        {open && <EarlierSafetyReport job={job} />}
        <View style={[styles.hero, compact && styles.compact]}>
          <View style={[styles.head, tight && styles.tightHead]}>
            <View style={styles.kicker}>
              <Tag label={status.label} tone={status.tone} icon={status.icon} />
              {showSaved ? <Tag label={online ? syncText.savedOnPhone : syncText.waitingToSend} tone="dark" icon="cloud-upload-outline" /> : null}
              {job.assigned_to ? <Text variant="footnote" tone="inverse">{actions.mine ? jobText.ownJob : assignmentLabel(job)}</Text> : null}
              {job.external_ref ? <Text selectable variant="smallStrong" tone="inverse" style={styles.number}>{commonText.workOrder(job.external_ref)}</Text> : null}
            </View>
            <Text variant={headingSize} accessibilityRole="header" tone="inverse">
              {heading}
            </Text>
            {place && issue && !longIssue ? <Text variant={tight ? 'subhead' : 'callout'} tone="inverse">{issue}</Text> : null}
            {model || serial ? (
              <View style={styles.equipment}>
                {model ? <Text variant="subhead" tone="inverse" style={styles.model}>{model}</Text> : null}
                {serial ? (
                  <View style={styles.serial}>
                    <Text variant="footnote" tone="inverse" accessible={false}>{commonText.serialPrefix}</Text>
                    <Text selectable variant="smallStrong" tone="inverse" style={styles.number}
                      accessibilityLabel={commonText.serialSpoken(serial)}>{serial}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
        {job.status === 'closed' || job.status === 'cancelled' ? (
          <View style={styles.times}>
            <Text variant="footnote" tone="secondary">{commonText.opened(dateTime(job.opened_at, 'second'))}</Text>
            {job.closed_at ? (
              <Text variant="footnote" tone="secondary">{`${jobStatusLook(job.status).label} ${dateTime(job.closed_at, 'second')}`}</Text>
            ) : null}
          </View>
        ) : null}
        <SiteAddress address={address} />
        {longIssue ? (
          <View style={styles.issue}>
            {place ? <Text variant="headline">{commonText.reportedIssue}</Text> : null}
            <Text selectable numberOfLines={expanded ? undefined : 4}>{expanded ? issue : preview}</Text>
            <Button label={expanded ? commonText.showLess : jobText.showIssue} variant="quiet"
              iconRight={expanded ? 'chevron-up' : 'chevron-down'} onPress={() => setExpanded(value => !value)} />
          </View>
        ) : null}
        {!actions.mine && (job.status === 'open' || job.status === 'in_progress') ? (
          <Banner tone="info" icon="account-outline">{jobText.assignedHelp}</Banner>
        ) : null}
        {view.rejectedChange ? <Text tone="danger">{jobText.refused}</Text> : view.local && !view.pendingCancel ? <Text variant="callout" tone="secondary">{jobText.pendingHelp}</Text> : null}

        {asset ? (
          <>
            <ListRow icon="layers-outline" title={commonText.equipment} subtitle={unitName} onPress={() => router.push({ pathname: '/asset/[id]', params: { id: asset.id } })} />
            <Divider />
            {asset.refrigerant || asset.voltage ? <ListRow title={commonText.nameplate} subtitle={[asset.refrigerant, asset.voltage].filter(Boolean).join(' · ')} /> : null}
            {asset.has_manuals && asset.equipment_model_id
              ? <ManualCoverage model={asset.equipment_model_id} id={asset.id} jobId={id} />
              : <ManualHelp warning disabled={!online} />}
            <ListRow title={commonText.serviceHistory} icon="history" onPress={() => router.push({ pathname: '/asset/[id]', params: { id: asset.id, view: 'history', fromVisit: 'true' } })} />
          </>
        ) : pendingAsset ? (
          <ListRow icon="layers-outline" title={unitName || commonText.equipment} subtitle={syncText.savedOnPhone} />
        ) : job.asset_id ? (
          <ListRow icon="layers-outline" title={jobText.linked} subtitle={jobText.reconnectUnit} />
        ) : nameplate ? (
          <Text variant="callout" tone="secondary">{jobText.savedNameplate}</Text>
        ) : actions.identify ? (
          <View>
            {repairs?.job[id] && <><UnlinkedRepair key={id} jobId={id} /><Divider /></>}
            <ListRow icon="history" title={jobText.chooseExisting} onPress={busy ? undefined : () => setPicking(true)} testID="choose-asset" />
            <Divider />
            <ListRow icon="pencil-outline" title={jobText.enterManually} onPress={busy ? undefined : () => { if (!saving.current) identify('manual'); }} />
          </View>
        ) : (
          <Text variant="callout" tone="secondary">{jobText.noUnit}</Text>
        )}

        {session ? (
          <>
            <SectionHeader title={commonText.diagnosis} />
            <DiagnosisRow session={session} visit={visit} available={!!visitId} ending={view.pendingAbandon} />
          </>
        ) : null}

        {open && job.assigned_to && !view.local && !pendingAsset ? <FollowUpLink id={id} /> : null}

        {actions.mine && !pendingAsset && !ending && (open || job.status === 'closed') ? (
          <>
            <EarlierReports job={job} saved={saved} />
            <EarlierVisitLogs job={job} exclude={ended ? visitId : undefined} />
          </>
        ) : null}

        {open && activeSession && !missingStep && repairs?.job[id] ? (
          <ListRow icon="file-document-outline" title={draftText.earlierRepair} subtitle={jobText.beforeDiagnosis}
            onPress={() => router.push(earlierRepairRoute(id, activeSession.id))} />
        ) : null}
        {actions.identify && hasUnit ? <ListRow icon="swap-horizontal" title={jobText.changeUnit} onPress={busy ? undefined : () => setPicking(true)} /> : null}
      </Screen>

      {duplicate && reviewing === duplicate.create.id && (
        <UnitConflictReview review={duplicate} site={siteDraft ?? null} busy={busy} refreshJob={query.refetch}
          onConfirm={(unit, draft) => void chooseAsset(unit, { ...duplicate.ids, draft })} onClose={() => { if (!saving.current) setReviewing(null); }} />
      )}
      <AssetPicker visible={picking} onClose={() => setPicking(false)} onPick={(a) => void chooseAsset(a)} onScan={() => {
        if (saving.current) return;
        setPicking(false);
        identify();
      }} />

      <Sheet
        visible={!!panel && (actions.cancel || busy)}
        onClose={() => { if (!saving.current) setPanel(null); }}
        title={confirmCancel ? jobText.cancelQuestion : jobText.manage}
        footer={confirmCancel ? (
          <>
            <Button label={jobText.cancelJob} variant="danger" size="large" block loading={busy} onPress={cancelJob} testID="confirm-cancel" />
            <Button label={jobText.keepJob} variant="ghost" size="large" block disabled={busy} onPress={() => setPanel(null)} />
          </>
        ) : null}
      >
        {cancelError ? <Banner tone="danger">{jobText.cancelFailed}</Banner> : null}
        <Text variant="headline">{place || preview || commonText.newJob}</Text>
        {place && preview ? <Text tone="secondary">{preview}</Text> : null}
        {job.external_ref ? <Text variant="callout" selectable>{commonText.workOrder(job.external_ref)}</Text> : null}
        <Text variant="callout" tone="secondary">{commonText.opened(dateTime(job.opened_at, 'second'))}</Text>
        <Divider />
        {confirmCancel ? (
          <Text variant="callout">
            {view.local
              ? jobText.offlineCancellation
              : jobText.cancelDetails}
          </Text>
        ) : (
          <ListRow icon="close-circle-outline" title={jobText.cancelJob} danger onPress={() => setPanel('cancel')} />
        )}
      </Sheet>
    </>
  );
}

function DiagnosisRow({ session, visit, available, ending }: {
  session: Session;
  visit: ReturnType<typeof useSessionQuery>;
  available: boolean;
  ending: boolean;
}) {
  const online = useOnline();
  const { relativeTime } = useWorkTime();
  const steps = session.step_count ? commonText.stepCount(session.step_count) : null;
  const denied = available && recordUnavailable(visit.error);
  if (available && session.status === 'abandoned' && !ending) {
    const log = visit.data;
    if (!denied && log?.id === session.id && log.job_id === session.job_id &&
        log.status === 'abandoned' && log.events.length) {
      const event = log.events.find(entry => entry.kind === 'abandoned');
      const details = [statusText.ended, endReason(event?.payload.reason), steps].filter(Boolean).join(' · ');
      return <ListRow icon="history" title={commonText.viewLog} subtitle={details}
        accessibilityLabel={commonText.logDetail(details)}
        onPress={() => router.push({ pathname: '/session/[id]', params: { id: session.id, history: 'show' } })} />;
    }
    if (!denied && !visit.isPending && !visit.isFetching) {
      return online ? (
        <ListRow icon="history" title={jobText.retryLog} subtitle={statusText.ended} onPress={() => void visit.refetch()} />
      ) : <ListRow icon="history" title={statusText.ended} subtitle={jobText.reconnectLog} />;
    }
    return <ListRow icon="history" title={statusText.ended} subtitle={denied ? jobText.logUnavailable : jobText.loadingLog} />;
  }

  const resume = available && !denied && !ending && (session.status === 'active' || session.status === 'concluded');
  const details = [steps, relativeTime(session.created_at)].filter(Boolean).join(' · ');
  return <ListRow icon="stethoscope" title={denied ? jobText.diagnosisUnavailable : ending ? statusText.ending : sessionStatusLabel(session.status)}
    subtitle={details}
    onPress={resume ? () => router.push({ pathname: '/session/[id]', params: { id: session.id } }) : undefined} />;
}

const styles = StyleSheet.create({
  hero: { minHeight: 168, justifyContent: 'center', borderRadius: 20, overflow: 'hidden', backgroundColor: color.offline.bg },
  compact: { minHeight: 128 },
  equipment: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: space.md, rowGap: space.xs },
  serial: { flexDirection: 'row', alignItems: 'baseline', gap: space.xs, maxWidth: '100%' },
  model: { maxWidth: '100%' },
  number: { flexShrink: 1, minWidth: 0 },
  times: { gap: space.xs },
  issue: { gap: space.sm, alignItems: 'flex-start' },
  head: { gap: space.sm, padding: space.lg },
  tightHead: { gap: space.xs, padding: space.md },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
});
