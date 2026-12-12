import { router } from 'expo-router';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated, { FadeInUp, ReduceMotion } from 'react-native-reanimated';

import { useData, useSyncState } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { color, Icon, PressableScale, radius, space, Text } from '@/ui';
import { useNow } from '@/ui/clock';

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * Persistent connection and outbox status (design/09-interaction.md): calm
 * while things send, loud only when a change needs a person.
 */
export function SyncBanner({ refusedReport }: { refusedReport?: string }) {
  const online = useOnline();
  const sync = useSyncState();
  const { engine } = useData();
  const now = useNow(sync.phase === 'backoff');

  let tone: 'offline' | 'sending' | 'retry' | 'attention' | null = null;
  if (refusedReport || sync.needsAttention > 0) {
    tone = 'attention';
  } else if (!online || sync.phase === 'offline') {
    tone = 'offline';
  } else if (sync.pending > 0 && sync.phase === 'backoff') {
    tone = 'retry';
  } else if (sync.pending > 0) {
    tone = 'sending';
  }
  if (!tone) {
    return null;
  }

  const seconds = sync.nextAttemptAt ? Math.max(0, Math.ceil((sync.nextAttemptAt - now) / 1000)) : 0;
  const content = {
    attention: {
      icon: 'alert-circle-outline' as const,
      title: refusedReport ? 'Review unsent report' : `${plural(sync.needsAttention, 'change')} need${sync.needsAttention === 1 ? 's' : ''} attention`,
      detail: refusedReport ? 'This report is still on your phone. Check why it didn’t send.' : sync.needsAttention === 1 ? 'The server did not accept it. Tap to review.' : 'The server did not accept them. Tap to review.',
      bg: color.danger.bg,
      fg: color.danger.text,
      onPress: () => router.push(refusedReport
        ? { pathname: '/sync/attention', params: { change: refusedReport } }
        : '/sync/attention'),
    },
    offline: {
      icon: 'cloud-off-outline' as const,
      title: 'Offline',
      detail: sync.pending > 0 ? `${plural(sync.pending, 'change')} saved on this phone` : 'Your work saves on this phone',
      bg: color.offline.bg,
      fg: color.offline.text,
      onPress: undefined,
    },
    retry: {
      icon: 'cloud-sync-outline' as const,
      title: `${plural(sync.pending, 'change')} waiting`,
      detail: seconds > 0 ? `Trying again in ${seconds} s. Tap to send now.` : 'Tap to send now.',
      bg: color.unverified.bg,
      fg: color.unverified.text,
      onPress: () => void engine.trigger('manual'),
    },
    sending: {
      icon: 'cloud-upload-outline' as const,
      title: `Sending ${plural(sync.pending, 'change')}`,
      detail: undefined,
      bg: color.info.bg,
      fg: color.info.text,
      onPress: undefined,
    },
  }[tone];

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
    <Animated.View
      entering={FadeInUp.duration(200).reduceMotion(ReduceMotion.System)}
      accessibilityLiveRegion="polite"
      testID="sync-banner"
    >
      {content.onPress ? (
        <PressableScale depth={0.985} accessibilityRole="button" accessibilityLabel={`${content.title}. ${content.detail ?? ''}`} onPress={content.onPress}>
          {body}
        </PressableScale>
      ) : (
        <View accessibilityRole="text" accessibilityLabel={`${content.title}. ${content.detail ?? ''}`}>
          {body}
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.card, paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 56 },
  text: { flex: 1, gap: 1 },
});
