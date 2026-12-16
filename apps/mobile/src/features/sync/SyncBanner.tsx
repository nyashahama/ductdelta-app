import { router } from 'expo-router';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { commonText, syncText } from '@/messages';
import { useData, useSyncState } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, color, Icon, PressableScale, radius, space, Text } from '@/ui';
import { useNow } from '@/ui/clock';

type BannerProps = {
  refusedReport?: string;
  refusedCancellation?: { id: string; changed: boolean };
  savedCopy?: string;
};

function reviewLink({ refusedReport, refusedCancellation }: BannerProps) {
  if (refusedReport) return {
    id: refusedReport, title: syncText.reviewUnsentReport, detail: syncText.reportOnPhone,
  };
  if (refusedCancellation) return {
    id: refusedCancellation.id, title: syncText.reviewCancel,
    detail: refusedCancellation.changed ? syncText.cancellationChanged : syncText.cancellationRefused,
  };
}

/**
 * Persistent connection and outbox status (design/09-interaction.md): calm
 * while things send, loud only when a change needs a person.
 */
function useSyncNotice(props: BannerProps = {}) {
  const { savedCopy } = props;
  const review = reviewLink(props);
  const online = useOnline();
  const sync = useSyncState();
  const { engine } = useData();
  const now = useNow(sync.phase === 'backoff');

  let tone: 'unchecked' | 'offline' | 'sending' | 'retry' | 'speech' | 'attention' | null = null;
  if (sync.countsFailed && !review) {
    tone = 'unchecked';
  } else if (review || sync.needsAttention > 0) {
    tone = 'attention';
  } else if (!online || sync.phase === 'offline') {
    tone = 'offline';
  } else if (sync.waitingForSpeech) {
    tone = 'speech';
  } else if (sync.pending > 0 && sync.phase === 'backoff') {
    tone = 'retry';
  } else if (sync.pending > 0) {
    tone = 'sending';
  }
  if (!tone) {
    return { sync, notice: null };
  }

  const seconds = sync.nextAttemptAt ? Math.max(0, Math.ceil((sync.nextAttemptAt - now) / 1000)) : 0;
  const delayed = (sync.retryAllowedAt ?? 0) > now;
  const content = {
    unchecked: {
      icon: 'alert-circle-outline' as const,
      title: syncText.checkSaved,
      detail: online ? syncText.noCounts : syncText.offlineNoCounts,
      bg: color.unverified.bg,
      fg: color.unverified.text,
      onPress: () => router.push('/sync'),
    },
    attention: {
      icon: 'alert-circle-outline' as const,
      title: review?.title ?? syncText.attentionCount(sync.needsAttention),
      detail: review?.detail ?? (sync.needsAttention === 1 ? syncText.reviewOne : syncText.reviewSeveral),
      bg: color.danger.bg,
      fg: color.danger.text,
      onPress: () => router.push(review
        ? { pathname: '/sync/attention', params: { change: review.id } }
        : '/sync/attention'),
    },
    offline: {
      icon: 'cloud-off-outline' as const,
      title: savedCopy && sync.pending > 0 ? syncText.offlineWaiting(sync.pending) : commonText.offline,
      detail: savedCopy ?? (sync.pending > 0 ? syncText.savedCount(sync.pending) : syncText.savesHere),
      bg: color.offline.bg,
      fg: color.offline.text,
      onPress: undefined,
    },
    speech: {
      icon: 'microphone-outline' as const,
      title: syncText.transcriptPending(sync.pending),
      detail: syncText.speechDelay(sync.pending),
      bg: color.info.bg,
      fg: color.info.text,
      onPress: () => router.push('/sync'),
    },
    retry: {
      icon: 'cloud-sync-outline' as const,
      title: syncText.waitingCount(sync.pending),
      detail: delayed ? syncText.delayedRetry(seconds)
        : seconds > 0 ? syncText.manualRetry(seconds) : syncText.tapToSend,
      bg: color.unverified.bg,
      fg: color.unverified.text,
      onPress: delayed ? () => router.push('/sync') : () => void engine.trigger('manual'),
    },
    sending: {
      icon: 'cloud-upload-outline' as const,
      title: syncText.sendingCount(sync.pending),
      detail: undefined,
      bg: color.info.bg,
      fg: color.info.text,
      onPress: undefined,
    },
  }[tone];

  return { sync, notice: { tone, content, delayed } };
}

/** Keep the link in the header so a signal change cannot move an answer under a tap. */
export function VisitConnection({ savedVisit, draft = false }: { savedVisit: boolean; draft?: boolean }) {
  const { sync, notice } = useSyncNotice();
  const info = savedVisit ? syncText.savedVisit : sync.phase !== 'idle' ? syncText.checking : draft ? syncText.online : null;
  const content = notice?.content ?? (info
    ? { icon: 'cloud-outline' as const, title: info, detail: undefined, bg: color.info.bg, fg: color.info.text }
    : { icon: 'check-all' as const, title: syncText.confirmed, detail: undefined, bg: color.verified.bg, fg: color.verified.text });
  const label = notice?.tone === 'unchecked' ? syncText.checkSync
    : notice?.tone === 'attention' ? syncText.shortReview(sync.needsAttention)
    : notice?.tone === 'speech' ? syncText.voiceSaved
    : notice?.tone === 'retry' && notice.delayed ? syncText.shortWaiting(sync.pending)
    : notice?.tone === 'retry' ? syncText.shortRetry(sync.pending)
    : notice?.tone === 'sending' ? syncText.shortSending(sync.pending)
    : content.title;
  const hint = notice?.tone === 'offline' && sync.pending ? syncText.shortWaiting(sync.pending)
    : notice && savedVisit ? syncText.savedVisit : null;
  return (
    <PressableScale accessibilityRole="button" accessibilityLiveRegion="polite"
      accessibilityLabel={[content.title, content.detail, notice && savedVisit && syncText.savedVisit].filter(Boolean).join('. ')}
      onPress={notice?.content.onPress ?? (() => router.push('/sync'))}
      testID="visit-connection" style={styles.link}>
      <View style={[styles.badge, { backgroundColor: content.bg }]}>
        <Icon name={content.icon} size={16} tint={content.fg} />
        <View style={styles.label}>
          <Text chrome variant="footnote" style={{ color: content.fg }} numberOfLines={hint ? 1 : 2}>{label}</Text>
          {hint && <Text chrome variant="footnote" style={{ color: content.fg }} numberOfLines={1}>{hint}</Text>}
        </View>
      </View>
    </PressableScale>
  );
}

/** Only a change that needs help should add a row above the Day list. */
export function useDaySync(short: boolean) {
  const { sync, notice } = useSyncNotice();
  if (!notice) return {};
  if (notice.tone !== 'offline' && notice.tone !== 'sending') {
    return { alert: <NoticeBar notice={notice} /> };
  }
  const { content } = notice;
  const sending = notice.tone === 'sending';
  const title = short && sending ? syncText.shortSending(sync.pending) : content.title;
  const detail = short && !sending
    ? (sync.pending ? syncText.shortWaiting(sync.pending) : syncText.savesHereShort)
    : content.detail;
  return {
    status: (
      <View testID="sync-banner" accessible accessibilityLiveRegion="polite"
        accessibilityLabel={[content.title, content.detail].filter(Boolean).join('. ')}>
        <Text variant="smallStrong" chrome>{title}</Text>
        {detail ? <Text variant="footnote" chrome tone="secondary">{detail}</Text> : null}
      </View>
    ),
  };
}

export function SyncBanner(props: BannerProps) {
  const { savedCopy } = props;
  const { notice } = useSyncNotice(props);
  const copy = savedCopy && notice?.tone !== 'offline'
    ? <Banner tone="info" icon="cloud-off-outline">{savedCopy}</Banner> : null;
  return <>{notice && <NoticeBar notice={notice} />}{copy}</>;
}

function NoticeBar({ notice }: { notice: NonNullable<ReturnType<typeof useSyncNotice>['notice']> }) {
  const { tone, content } = notice;
  const body = (
    <View style={[styles.bar, { backgroundColor: content.bg }]}>
      {tone === 'sending' ? <ActivityIndicator size="small" color={content.fg} /> : <Icon name={content.icon} size={22} tint={content.fg} />}
      <View style={styles.text}>
        <Text variant="bodyStrong" style={{ color: content.fg }} chrome>
          {content.title}
        </Text>
        {content.detail ? (
          <Text variant="footnote" style={{ color: content.fg }} chrome>
            {content.detail}
          </Text>
        ) : null}
      </View>
      {content.onPress ? <Icon name="chevron-right" size={22} tint={content.fg} /> : null}
    </View>
  );

  return (
    <View accessibilityLiveRegion="polite" testID="sync-banner">
      {content.onPress ? (
        <PressableScale depth={0.985} accessibilityRole="button" accessibilityLabel={`${content.title}. ${content.detail ?? ''}`} onPress={content.onPress}>
          {body}
        </PressableScale>
      ) : (
        <View accessibilityRole="text" accessibilityLabel={`${content.title}. ${content.detail ?? ''}`}>
          {body}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  link: { width: '43%', minHeight: 48, alignItems: 'flex-end', justifyContent: 'center' },
  badge: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.button },
  label: { flexShrink: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.card, paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 56 },
  text: { flex: 1, gap: 1 },
});
