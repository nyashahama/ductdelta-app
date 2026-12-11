import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeOut, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import { describeMutation, describeProblem } from '@/features/sync/describeMutation';
import { invalidateFor, useData } from '@/offline/DataProvider';
import { deleteFiles } from '@/offline/files';
import { useOnline } from '@/offline/network';
import { parseBody, type OutboxRow } from '@/offline/outbox';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, color, EmptyState, haptics, Icon, Loading, radius, Screen, Sheet, space, Tag, Text, useToast } from '@/ui';
import { dateTime, relativeTime } from '@/ui/format';

/** Flattens a JSON object into readable `path: value` lines. */
function lines(value: unknown, prefix = '', out: [string, string][] = []): [string, string][] {
  if (out.length >= 40) {
    return out;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      lines(inner, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push([prefix, 'none']);
    }
    value.forEach((inner, index) => lines(inner, `${prefix}[${index + 1}]`, out));
  } else {
    out.push([prefix || 'value', value === null || value === undefined ? '—' : String(value)]);
  }
  return out;
}

function Details({ title, value }: { title: string; value: unknown }) {
  return (
    <View style={styles.details}>
      <Text variant="kicker" tone="secondary">
        {title}
      </Text>
      {lines(value).map(([key, text]) => (
        <View key={key} style={styles.line}>
          <Text variant="footnote" tone="secondary" style={styles.key}>
            {key.replaceAll('_', ' ')}
          </Text>
          <Text variant="footnote" selectable style={styles.value}>
            {text}
          </Text>
        </View>
      ))}
    </View>
  );
}

function AttentionCard({ row, onRetry, onDiscard }: { row: OutboxRow; onRetry: () => Promise<void>; onDiscard: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const online = useOnline();
  const label = describeMutation(row);
  const dependent = row.last_status_code === 424;
  let current: unknown = null;
  try {
    current = row.server_current ? JSON.parse(row.server_current) : null;
  } catch {
    current = row.server_current;
  }
  return (
    <Animated.View layout={LinearTransition.reduceMotion(ReduceMotion.System)} exiting={FadeOut.duration(160)} style={styles.card} testID={`attention-${row.id}`}>
      <View style={styles.top}>
        <View style={[styles.icon, dependent && styles.iconMuted]}>
          <Icon name={dependent ? 'link-variant' : 'alert-circle-outline'} size={24} tint={dependent ? color.text.secondary : color.danger.text} />
        </View>
        <View style={styles.flex}>
          <Text variant="headline">{label.title}</Text>
          {label.detail ? (
            <Text variant="callout" tone="secondary" numberOfLines={2}>
              {label.detail}
            </Text>
          ) : null}
          <Text variant="footnote" tone="muted">{`Saved ${relativeTime(row.created_at).toLowerCase()}`}</Text>
        </View>
        {row.last_status_code ? <Tag label={String(row.last_status_code)} tone={dependent ? 'neutral' : 'danger'} /> : null}
      </View>
      <Text variant="body">{describeProblem(row)}</Text>
      {open ? (
        <View style={styles.open}>
          <Text variant="footnote" tone="secondary">{`Saved on this phone ${dateTime(row.created_at)} · ${row.method} ${row.path}`}</Text>
          {row.last_error ? (
            <Text variant="footnote" tone="secondary" selectable>
              {`Server said: ${row.last_error}`}
            </Text>
          ) : null}
          <Details title="Your change" value={parseBody(row)} />
          {current !== null ? <Details title="What the server has now" value={current} /> : null}
        </View>
      ) : null}
      <View style={styles.actions}>
        <Button
          label="Try again"
          icon="refresh"
          size="regular"
          loading={busy}
          disabled={!online}
          onPress={() => {
            setBusy(true);
            void onRetry().finally(() => setBusy(false));
          }}
          style={styles.flex}
          testID="attention-retry"
        />
        <Button label={open ? 'Less' : 'Details'} variant="secondary" onPress={() => setOpen(!open)} style={styles.flex} />
        <Button label="Drop" icon="delete-outline" variant="quiet" onPress={onDiscard} testID="attention-discard" />
      </View>
    </Animated.View>
  );
}

/** design/17-mobile.md §4.5: changes the server refused, for the technician to settle. */
export default function AttentionScreen() {
  const { outbox, engine } = useData();
  const queryClient = useQueryClient();
  const toast = useToast();
  const online = useOnline();
  const { rows, loaded } = useOutboxRows();
  const [discarding, setDiscarding] = useState<OutboxRow | null>(null);
  const attention = rows.filter((r) => r.status === 'needs_attention');

  if (!loaded) {
    return <Loading label="Loading changes" />;
  }

  async function retry(row: OutboxRow) {
    await outbox.retry(row.id);
    await engine.refreshCounts();
    haptics.tap();
    toast('Sending again');
    void engine.trigger('manual');
  }

  async function discard(row: OutboxRow) {
    deleteFiles(await outbox.discard(row.id));
    invalidateFor(queryClient, row);
    await engine.refreshCounts();
    haptics.warning();
    toast('Change dropped');
  }

  return (
    <Screen topInset={false}>
      {attention.length === 0 ? (
        <EmptyState icon="check-circle-outline" title="Nothing needs you" message="Every change saved on this phone has been sent or is waiting its turn." actionLabel="Back" onAction={() => router.back()} />
      ) : (
        <>
          <Text variant="body" tone="secondary">
            The server could not accept these. Nothing is lost until you drop it.
          </Text>
          {!online ? <Banner tone="offline">Connect to try these again.</Banner> : null}
          {attention.map((row) => (
            <AttentionCard key={row.id} row={row} onRetry={() => retry(row)} onDiscard={() => setDiscarding(row)} />
          ))}
        </>
      )}
      <Sheet
        visible={discarding !== null}
        onClose={() => setDiscarding(null)}
        title="Drop this change?"
        subtitle="It is deleted from this phone, with any photo or recording attached. This cannot be undone."
        footer={
          <View style={styles.sheetActions}>
            <Button
              label="Drop change"
              variant="danger"
              size="large"
              block
              onPress={() => {
                const row = discarding;
                setDiscarding(null);
                if (row) {
                  void discard(row);
                }
              }}
              testID="confirm-discard"
            />
            <Button label="Keep it" variant="secondary" size="large" block onPress={() => setDiscarding(null)} />
          </View>
        }
      >
        {discarding ? (
          <View style={styles.preview}>
            <Text variant="headline">{describeMutation(discarding).title}</Text>
            {describeMutation(discarding).detail ? (
              <Text variant="callout" tone="secondary">
                {describeMutation(discarding).detail}
              </Text>
            ) : null}
          </View>
        ) : null}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: color.bg.surface, borderRadius: radius.card, padding: space.lg, gap: space.md },
  top: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  icon: { width: 44, height: 44, borderRadius: 12, backgroundColor: color.danger.bg, alignItems: 'center', justifyContent: 'center' },
  iconMuted: { backgroundColor: color.bg.canvas },
  flex: { flex: 1, gap: 2 },
  open: { gap: space.md },
  details: { gap: space.xs, backgroundColor: color.bg.canvas, borderRadius: radius.button, padding: space.md },
  line: { flexDirection: 'row', gap: space.md },
  key: { width: 120 },
  value: { flex: 1 },
  actions: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  sheetActions: { gap: space.sm },
  preview: { backgroundColor: color.bg.surface, borderRadius: radius.button, padding: space.md, gap: 2 },
});
