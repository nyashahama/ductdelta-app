import { router } from 'expo-router';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { JobDetail } from '@/api/schemas';
import { ProfileAvatar } from '@/features/me/ProfileAvatar';
import { visitPreview } from '@/features/session/model';
import { readoutStyle } from '@/features/session/ReadingInstrument';
import { useReadingDraft } from '@/features/session/readingDraft';
import { formatNumber, parseReading, readingGauge, unitLabel } from '@/features/session/units';
import { SafetyNote } from '@/features/session/StepCardView';
import { usePendingStep } from '@/features/session/useSessionLive';
import { SyncBanner } from '@/features/sync/SyncBanner';
import { commonText, jobText, readingText, statusText, syncText, visitText } from '@/messages';
import { useSyncState } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Button, color, Icon, palette, PressableScale, Tag, Text } from '@/ui';
import { equipmentName, visitHeading, visitUnit } from '@/ui/format';
import { captionShade } from '@/ui/Photo';
import { useWorkTime } from '@/ui/useWorkTime';

import { useWorkday } from './Workday';

function Scale({ gauge }: { gauge: ReturnType<typeof readingGauge> }) {
  if (!gauge || gauge.marker === null) return null;
  const { expected } = gauge;
  const [start, end] = gauge.expectedBand;
  const low = formatNumber(expected.value - (expected.tolerance ?? 0));
  const high = formatNumber(expected.value + (expected.tolerance ?? 0));
  return (
    <View style={styles.scale} aria-hidden>
      <View style={styles.ticks}>
        {Array.from({ length: 61 }, (_, i) => (
          <View key={i} style={{ width: 1.5, height: i % 12 === 0 ? 21 : i % 3 === 0 ? 15 : 9,
            backgroundColor: i / 60 >= start && i / 60 <= end ? color.verified.text : palette.blue200 }} />
        ))}
      </View>
      <View style={[styles.band, { left: `${100 * start}%`, width: `${100 * (end - start)}%` }]} />
      <View style={[styles.needle, { left: `${100 * gauge.marker}%` }]}><View style={styles.dot} /></View>
      {[[start, end - start < 0.21 && high !== low ? low + '–' + high : low], [end, high]].map(([at, label], index) => (
        index === 1 && end - start < 0.21 ? null :
          <Text key={index} variant="footnote" tone="secondary" align="center" numberOfLines={1}
            style={[styles.tickLabel, { left: `${100 * Number(at)}%` }]}>{label}</Text>
      ))}
    </View>
  );
}

export function ActiveVisit({ job, sessionId }: { job: JobDetail; sessionId: string }) {
  const { syncTime } = useWorkTime();
  const { upcoming, jobs, current, repair, correction, resume, visit, session, missingStep, setOverview } = useWorkday();
  const { width, height, fontScale } = useWindowDimensions();
  const queueLabel = jobs.hasNextPage ? jobText.allJobs : jobText.count(upcoming.length);
  const small = width <= 340 || height < 730;
  const { top, bottom } = useSafeAreaInsets();
  const { data, isPending, opening, isError } = visit;
  const online = useOnline();
  usePendingStep(sessionId, !opening && session.pending);
  const preview = missingStep ? {
    card: null, title: jobText.newerCheck, detail: jobText.updateHelp, action: commonText.updateVisit,
  } : data ? visitPreview(session, online) : {
    card: null, title: isPending ? jobText.checkingVisit : jobText.unavailableVisit,
    detail: isPending ? '' : jobText.retryVisit, action: commonText.openVisit,
  };
  const card = preview.card;
  const lookup = useReadingDraft(sessionId, card?.kind === 'test' ? card.seq : undefined);
  const failed = card?.kind === 'test' && lookup.isError;
  const draft = failed ? undefined : lookup.data;
  const value = draft ? parseReading(draft.text) : null;
  const reading = draft && value !== null ? { value, unit: draft.unit } : null;
  const gauge = readingGauge(card?.expected, reading, reading?.unit);
  const numberWidth = Math.min(width, 720) - (small || width < 375 ? 60 : 82)
    - (draft ? unitLabel(draft.unit).length * 10 * fontScale + 14 : 0);
  const scaleFits = gauge && draft && reading && fontScale < 1.4 && draft.text.length <= 6 && numberWidth >= 141 + draft.text.length * 14;
  const stamp = Math.max(Date.parse(session.lastSavedAt ?? '') || 0, Date.parse(draft?.savedAt ?? '') || 0);
  const sync = useSyncState();
  const offline = !online || sync.phase === 'offline';
  const savedVisit = !!(jobs.data?._offline || data?._offline || (isError && data) || (jobs.isError && !jobs.isFetchNextPageError));
  const draftClear = card?.kind !== 'test' || draft === null;
  const synced = !sync.countsFailed && draftClear && !missingStep && !!data && online && !savedVisit && sync.phase === 'idle' && !sync.pending && !sync.needsAttention;
  const offlineDetail = sync.countsFailed ? syncText.checkSync : sync.pending ? syncText.shortWaiting(sync.pending) : syncText.savedHereShort;
  const attention = (!sync.countsFailed && sync.needsAttention > 0) || !!current?.refusedReport;
  const equipment = equipmentName(job.asset);
  const unit = visitUnit(job.asset);
  const name = job.asset?.site_name?.trim() || equipment || jobText.activeVisit;
  const number = card?.step_number;
  const pressure = ['Pa', 'kPa', 'psig', 'inWC'].includes(card?.expected?.unit ?? '');
  const measurement = pressure ? (small ? readingText.pressure : readingText.pressureTest) : (small ? readingText.test : readingText.measurement);
  const stepLabel = !card ? commonText.diagnosis : card.escalation ? visitText.paused
    : card.kind === 'test' ? measurement : jobText.stepKinds[card.kind];
  const rowStyle = [styles.row, small && { minHeight: 49, gap: 6 }];
  const concluded = session.position === 'concluded';
  const report = session.position !== 'closed' && repair;
  const proceed = correction ? resume : session.position === 'closed'
    ? () => router.push({ pathname: '/job/[id]', params: { id: job.id } })
    : session.accepted && !report ? () => router.push({ pathname: '/session/[id]/close', params: { id: sessionId } })
      : () => router.push({ pathname: '/session/[id]', params: { id: sessionId } });
  const heroHeight = card?.safety.length ? (small ? 210 : 252)
    : Math.max(small ? 226 : 314, Math.min(390, height - (small ? 436 : 493) - Math.max(0, bottom - 12)));
  const titleSize = visitHeading(name, (Math.min(width, 720) - 48) / fontScale,
    small ? 'title1' : width < 390 || name.length > 17 ? 'display' : 'hero');
  const draftDetail = !reading ? readingText.finishEntering
    : gauge?.detail ?? syncText.savedOnPhone;
  const task = failed ? {
    label: jobText.retryDraft, onPress: () => void lookup.refetch(),
  } : draft ? {
    label: jobText.draftReading(draft.text, unitLabel(draft.unit), draftDetail, preview.title),
    onPress: () => router.push({ pathname: '/session/[id]', params: { id: sessionId, reading: String(draft.cardSeq) } }),
  } : { label: preview.title + '. ' + preview.detail, onPress: proceed };
  const content = (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} testID={`job-${job.id}`}>
      <View style={[styles.hero, small && styles.smallHero, { minHeight: heroHeight - top, paddingTop: 8 }]}>
        <View style={styles.sky} />
        <View style={styles.tools}>
          <PressableScale style={styles.jobs} accessibilityRole="button" accessibilityLabel={jobText.viewAll} onPress={() => setOverview(true)}>
            <Icon name="layers" size={19} /><Text variant="smallStrong" chrome>{queueLabel}</Text><Icon name="chevron-down" size={17} />
          </PressableScale>
          <PressableScale style={styles.avatar} accessibilityLabel={commonText.profile} accessibilityRole="button" onPress={() => router.navigate('/me')}>
            <ProfileAvatar />
          </PressableScale>
        </View>
        <PressableScale style={styles.site} onPress={() => router.push({ pathname: '/job/[id]', params: { id: job.id } })}
          accessibilityRole="button" accessibilityLabel={[jobText.detailsFor(name), unit.spoken, job.asset?.site_address,
            job.external_ref, offline ? jobText.offlineDetail(offlineDetail) : savedVisit && jobText.savedVisit].filter(Boolean).join('. ')}>
          {/* The first 25 dp are already on the opaque status pill. */}
          <View pointerEvents="none" style={[captionShade, { top: -40 }]} />
          <View style={[styles.meta, styles.status]} accessibilityLiveRegion="polite">
            {offline ? (
              <>
                <Icon name="cloud-off-outline" size={16} tint={palette.white} />
                <Text variant="kicker" tone="inverse" chrome>{commonText.offline}</Text>
                <Text variant="footnote" tone="inverse" chrome style={styles.shrink}>{offlineDetail}</Text>
              </>
            ) : (
              <>
                {savedVisit ? <Icon name="history" size={16} tint={palette.white} /> : <View style={styles.online} />}
                <Text variant="kicker" tone="inverse" chrome style={styles.shrink}>{savedVisit ? jobText.savedVisit : jobText.visitInProgress}</Text>
              </>
            )}
          </View>
          {job.external_ref ? <Text variant="kicker" tone="inverse">{job.external_ref}</Text> : null}
          <Text variant={titleSize} tone="inverse" accessibilityRole="header">{name}</Text>
          <View style={styles.meta}>
            <Icon name={unit.caption ? 'hvac' : 'clipboard-text-outline'} size={17} tint={palette.white} />
            <Text variant="smallStrong" tone="inverse" numberOfLines={2} style={styles.shrink}>{unit.caption || job.reported_fault || commonText.jobDetails}</Text>
          </View>
        </PressableScale>
      </View>
      <View style={[styles.panel, (small || width < 375) && styles.compact]}>
        {(!offline || attention) && <SyncBanner refusedReport={current?.refusedReport} />}
        {card && card.safety.length > 0 && <SafetyNote card={card} />}
        <PressableScale testID="visit-preview" style={[styles.task, small && { padding: 14, gap: 4 }]} onPress={task.onPress}
          disabled={card?.kind === 'test' && lookup.isPending} accessibilityRole="button" accessibilityLabel={task.label}
          accessibilityHint={failed ? preview.title : undefined}>
          <View style={styles.line}>
            <Text tone="action" variant="kicker">
              {number ? String(number).padStart(2, '0') + ' / ' : ''}{stepLabel}
            </Text>
            {failed ? <Tag tone="unverified" icon="refresh" label={commonText.tryAgain} />
              : draft ? <View style={styles.badge}><Icon name="pencil-outline" size={14} tint={color.action.primary} /><Text tone="action" variant="footnote">{commonText.draft}</Text></View>
              : !card?.escalation && <Tag tone="brand" label={concluded ? commonText.ready : statusText.inProgress} />}
          </View>
          <Text variant={small ? 'title3' : 'title2'}>{preview.title}</Text>
          {failed ? <Text tone="secondary">{jobText.draftFailed}</Text> : draft ? <>
            <View style={[styles.reading, small && { minHeight: 50 }]}>
              <Text variant="display" numberOfLines={1} adjustsFontSizeToFit
                style={[styles.shrink, readoutStyle(draft.text, numberWidth - (scaleFits ? 141 : 0), 36, fontScale)]}>{draft.text}</Text>
              <Text variant="smallStrong" tone="secondary">{unitLabel(draft.unit)}</Text>
              {scaleFits && <Scale gauge={gauge} />}
            </View>
            <Text variant="smallStrong" tone="secondary">{draftDetail}</Text>
          </> : <Text tone="secondary">{preview.detail}</Text>}
        </PressableScale>
        <View>
          <PressableScale style={rowStyle} accessibilityRole="button" onPress={() => router.push({ pathname: '/session/[id]', params: { id: sessionId, history: 'show' } })}>
            <Icon name="history" size={21} tint={color.text.secondary} />
            <Text variant="smallStrong" style={styles.grow}>{commonText.visitLog}</Text>
            {stamp > 0 && <Text variant="subhead" tone="secondary" style={styles.shrink}>{jobText.savedTime(syncTime(stamp), small)}</Text>}
            <Icon name="chevron-right" size={18} tint={color.text.secondary} />
          </PressableScale>
          <PressableScale style={[rowStyle, styles.divider]} accessibilityRole="button" onPress={() => router.push('/sync')}>
            <Icon name="layers" size={18} tint={color.text.secondary} />
            <Text variant="smallStrong" style={styles.grow}>{equipment || jobText.visitStatus}</Text>
            <Icon name={synced ? 'check-all' : 'cloud-outline'} size={19} tint={synced ? color.verified.text : color.text.secondary} />
            <Text variant="smallStrong" tone={synced ? 'verified' : 'secondary'}>{synced ? syncText.confirmed : syncText.view}</Text>
          </PressableScale>
        </View>
      </View>
    </ScrollView>
  );
  return (
    <View style={[styles.root, { paddingTop: top }]}>
      {content}
      <View style={[styles.action, small && { paddingHorizontal: 16 }]}>
        <Button block size="large" label={correction ? syncText.openUnsentReport : report ? commonText.resumeRepair : preview.action} iconRight="arrow-right"
          testID={`resume-${job.id}`} onPress={report ? () => router.push(report) : proceed} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.white },
  action: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 24, paddingVertical: 10 },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', flexGrow: 1 },
  hero: { overflow: 'hidden', backgroundColor: palette.blue900, justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 50, gap: 24 },
  smallHero: { gap: 12 },
  sky: { position: 'absolute', left: 0, right: 0, top: 0, height: 84, backgroundImage: 'linear-gradient(to bottom, rgba(255,255,255,.93), rgba(255,255,255,.71) 42%, rgba(255,255,255,0))' },
  tools: { zIndex: 1, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  jobs: { minHeight: 48, backgroundColor: palette.white, paddingHorizontal: 14, gap: 8, flexDirection: 'row', alignItems: 'center', borderRadius: 25 },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: palette.white, alignItems: 'center', justifyContent: 'center' },
  site: { paddingHorizontal: 4, gap: 5 },
  status: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, backgroundColor: palette.blue900, borderRadius: 14 },
  online: { width: 8, height: 8, borderRadius: 4, backgroundColor: palette.aqua },
  meta: { minHeight: 25, flexDirection: 'row', alignItems: 'center', gap: 7 },
  panel: { backgroundColor: palette.white, flexGrow: 1, borderTopLeftRadius: 30, borderTopRightRadius: 30, marginTop: -37, paddingHorizontal: 24, paddingTop: 22, gap: 14 },
  compact: { paddingHorizontal: 16, paddingTop: 14, gap: 10 },
  task: { padding: 17, borderRadius: 22, backgroundColor: color.info.bg, gap: 8 },
  badge: { flexDirection: 'row', gap: 5, backgroundColor: palette.white, borderRadius: 9, minHeight: 28, paddingHorizontal: 10, alignItems: 'center' },
  reading: { flexDirection: 'row', gap: 7, alignItems: 'center', minHeight: 58 },
  scale: { flex: 1, minWidth: 96, maxWidth: 178, marginLeft: 26, marginRight: 12, height: 54 },
  ticks: { flexDirection: 'row', height: 28, alignItems: 'flex-end', justifyContent: 'space-between' },
  band: { position: 'absolute', height: 6, top: 22, backgroundColor: color.verified.text },
  needle: { position: 'absolute', width: 4, height: 24, marginLeft: -2, top: 5, backgroundColor: color.action.primary },
  dot: { width: 10, height: 10, borderRadius: 5, marginLeft: -3, marginTop: -4, backgroundColor: color.action.primary },
  tickLabel: { position: 'absolute', width: 76, top: 32, marginLeft: -38 },
  line: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 4, justifyContent: 'space-between', alignItems: 'center' },
  row: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 9 },
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  divider: { borderTopWidth: 1, borderColor: color.bg.sunken },
});
