import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';

import { describeError } from '@/api/errors';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { backToProfile, DetailIntro } from '@/features/me/ProfileDetails';
import { cancellationJob, canRetry, changeForDisplay, describeProblem, readableFields, repairConflict, reportFields, serverCopy, serverMessage } from '@/features/sync/describeMutation';
import { isNewJob, useDisplayChanges, type DisplayChange } from '@/features/sync/displayChanges';
import { syncText } from '@/messages';
import { invalidateFor, useData } from '@/offline/DataProvider';
import { deleteFiles } from '@/offline/files';
import { useOnline } from '@/offline/network';
import type { OutboxRow } from '@/offline/outbox';
import { useOutboxRows } from '@/offline/useOutbox';
import { Banner, Button, color, haptics, Icon, Loading, radius, Screen, Sheet, space, Text, useToast } from '@/ui';
import { TopBar } from '@/ui/TopBar';
import { useWorkTime } from '@/ui/useWorkTime';

function Details({ title, fields }: { title: string; fields: [string, string][] }) {
  return (
    <View style={styles.details}>
      <Text variant="kicker" tone="secondary">
        {title}
      </Text>
      {fields.map(([key, text], index) => (
        <View key={key + index} style={styles.line}>
          <Text variant="footnote" tone="secondary">
            {key}
          </Text>
          <Text variant="callout" selectable>
            {text}
          </Text>
        </View>
      ))}
    </View>
  );
}

function AttentionCard({ item, selected, retry, onRetry, onDiscard }: {
  item: DisplayChange;
  selected: boolean;
  retry: boolean;
  onRetry: () => Promise<void>;
  onDiscard: () => void;
}) {
  const { row, label, savedAt } = item;
  const { dateTime, relativeTimeInSentence } = useWorkTime();
  const [open, setOpen] = useState(selected);
  const [busy, setBusy] = useState(false);
  const online = useOnline();
  const toast = useToast();
  const saved = syncText.savedAt(savedAt || relativeTimeInSentence(row.created_at));
  const dependent = row.last_status_code === 424;
  const conflict = repairConflict(row);
  const job = conflict ? row.resource_id : cancellationJob(row);
  const said = serverMessage(row.last_error);
  const body = changeForDisplay(row);
  const endNote = row.path.endsWith('/abandon') && typeof body.note === 'string' && body.note.trim() ? body.note : null;
  const note = body.kind === 'note' ? label.detail : endNote;
  const correction = body.kind === 'correction' && row.path === `/v1/sessions/${row.resource_id}/events` ? label.detail : null;
  const report = row.path.endsWith('/close') ? reportFields(body.fix_record, dateTime) : [];
  const yours = open ? (report.length ? report : readableFields(body, dateTime)) : [];

  async function copyDetails() {
    const text = note ?? correction ?? report.map(([label, value]) => `${label}: ${value}`).join('\n');
    if (!text) return;
    const kind = note ? 'Note' : correction ? 'Correction' : 'Report';
    const failed = `Could not copy the ${kind.toLowerCase()}. Select the text in the details.`;
    try {
      const copied = await Clipboard.setStringAsync(text, { android: { isSensitive: true } });
      toast(copied ? `${kind} copied` : failed, copied ? 'success' : 'warning');
    } catch {
      toast(failed, 'warning');
    }
  }
  const theirs = !open ? [] : conflict ? reportFields(conflict.confirmed, dateTime) : readableFields(serverCopy(row), dateTime);
  return (
    <Animated.View exiting={FadeOut.duration(160)} style={styles.card} testID={`attention-${row.id}`}>
      <View style={styles.top}>
        <View style={[styles.icon, dependent && styles.iconMuted]}>
          <Icon name={dependent ? 'link-variant' : 'alert-circle-outline'} size={24} tint={dependent ? color.text.secondary : color.danger.text} />
        </View>
        <View style={styles.flex}>
          <Text variant="headline">{label.title}</Text>
          {item.site && <Text variant="bodyStrong">{item.site}</Text>}
          {label.detail ? (
            <Text variant="callout" tone="secondary" numberOfLines={2}>
              {label.detail}
            </Text>
          ) : null}
          <Text variant="footnote" tone="muted">{saved}</Text>
        </View>
      </View>
      <Text variant="body">{describeProblem(row)}</Text>
      <Button
        label={open ? 'Hide details' : 'Show details'}
        iconRight={open ? 'chevron-up' : 'chevron-down'}
        variant="quiet"
        expanded={open}
        onPress={() => setOpen(!open)}
        style={styles.disclosure}
        testID="attention-details"
      />
      {report.length > 0 && <Button label="Copy report" icon="content-copy" block onPress={() => void copyDetails()} />}
      {open ? (
        <View style={styles.open}>
          <Text variant="footnote" tone="secondary">{syncText.savedHere(savedAt || dateTime(row.created_at))}</Text>
          {said && !conflict && said !== describeProblem(row) ? (
            <Text variant="footnote" tone="secondary" selectable>
              {`Server said: ${said}`}
            </Text>
          ) : null}
          {yours.length > 0 ? <Details title="Your change" fields={yours} /> : null}
          {theirs.length > 0 ? <Details title={conflict ? 'Confirmed report' : 'What the server has now'} fields={theirs} /> : null}
        </View>
      ) : null}
      <View style={styles.actions}>
        {retry ? (
          <Button
            label="Try again"
            icon="refresh"
            loading={busy}
            disabled={!online}
            onPress={() => {
              setBusy(true);
              void onRetry().catch((error: unknown) => toast(describeError(error), 'warning')).finally(() => setBusy(false));
            }}
            block
            testID="attention-retry"
          />
        ) : null}
        {job ? <Button label="View job" iconRight="arrow-right" block
          onPress={() => router.dismissTo({ pathname: '/job/[id]', params: { id: job } })} /> : null}
        {!retry && correction ? <>
          {row.last_status_code === 409 && <Button label="Open diagnosis" iconRight="arrow-right" block
            onPress={() => router.dismissTo({ pathname: '/session/[id]', params: { id: row.resource_id } })} />}
          <Button label="Copy correction" icon="content-copy" variant="secondary" block onPress={() => void copyDetails()} />
        </> : null}
        {!retry && note ? <Button label="Copy note" icon="content-copy" onPress={() => void copyDetails()} block /> : null}
        <Button label={body.kind === 'note' ? 'Discard note' : 'Discard change'} icon="delete-outline" variant="ghost"
          accessibilityHint={savedAt ? saved : undefined} disabled={busy} onPress={onDiscard} block testID="attention-discard" />
      </View>
    </Animated.View>
  );
}

/** design/17-mobile.md §4.5: changes the server refused, for the technician to settle. */
export default function AttentionScreen() {
  const { change } = useLocalSearchParams<{ change?: string }>();
  const { outbox, engine } = useData();
  const queryClient = useQueryClient();
  const toast = useToast();
  const online = useOnline();
  const { rows, loaded, failed, retry: retryStorage } = useOutboxRows();
  const [discarding, setDiscarding] = useState<DisplayChange | null>(null);
  const attention = rows.filter(r => r.status === 'needs_attention');
  if (change) attention.sort((a, b) => Number(b.id === change) - Number(a.id === change));
  const items = useDisplayChanges(attention);
  if (failed) return <StorageUnavailable retry={retryStorage} />;

  async function retry(row: OutboxRow) {
    if (!await outbox.retry(row.id)) {
      toast('This change is no longer ready to retry.', 'warning');
      return;
    }
    await engine.refreshCounts();
    haptics.tap();
    toast('Queued to send again', 'info');
    void engine.trigger('manual');
  }

  async function discard(row: OutboxRow) {
    const files = await outbox.discard(row.id);
    if (!files) {
      toast('This change already left the review list.', 'warning');
      return;
    }
    deleteFiles(files);
    invalidateFor(queryClient, [{ row }]);
    await engine.refreshCounts();
    haptics.warning();
    toast('Change discarded');
  }

  return (
    <>
      <TopBar title="Needs attention" onBack={backToProfile} />
      <Screen topInset={false} contentStyle={styles.screen} footer={loaded && !attention.length ? (
        <Button label="View sync status" size="large" block onPress={() => router.replace('/sync')} />
      ) : undefined}>
        {!loaded ? <Loading label="Loading changes" /> : attention.length === 0 ? (
          <DetailIntro title="Nothing to review" icon={rows.length ? 'cloud-upload-outline' : 'check-all'}
            tone={rows.length ? 'brand' : 'verified'} message={rows.length === 0 ? 'Nothing is waiting to send.'
              : rows.length === 1 ? '1 change hasn’t synced yet.' : `${rows.length} changes haven’t synced yet.`} />
        ) : (
          <>
            <Text variant="body" tone="secondary">
              The server could not accept these changes. They are still on this phone.
            </Text>
            {!online && attention.some(row => canRetry(row, attention))
              ? <Banner tone="offline">Connect to try again where available.</Banner> : null}
            {items.map(item => (
              <AttentionCard key={item.row.id} item={item} retry={canRetry(item.row, attention)}
                selected={item.row.id === change} onRetry={() => retry(item.row)} onDiscard={() => setDiscarding(item)} />
            ))}
          </>
        )}
        <Sheet
          visible={discarding !== null}
          onClose={() => setDiscarding(null)}
          title="Discard this change?"
          subtitle={discarding && isNewJob(discarding.row) ? syncText.discardJob
            : 'It is deleted from this phone, with any photo or recording attached. This cannot be undone.'}
          footer={
            <View style={styles.sheetActions}>
              <Button
                label="Discard change"
                variant="danger"
                size="large"
                block
                onPress={() => {
                  const row = discarding?.row;
                  setDiscarding(null);
                  if (row) {
                    void discard(row).catch((error: unknown) => toast(describeError(error), 'warning'));
                  }
                }}
                testID="confirm-discard"
              />
              <Button label="Keep it" variant="secondary" size="large" block onPress={() => setDiscarding(null)} />
            </View>
          }
        >
          {discarding ? (
            <View style={styles.preview} testID="discard-preview">
              <Text variant="headline">{discarding.label.title}</Text>
              {discarding.site && <Text variant="bodyStrong">{discarding.site}</Text>}
              {discarding.savedAt && <Text variant="subhead">{syncText.savedAt(discarding.savedAt)}</Text>}
              {discarding.label.detail && (
                <Text variant="callout" tone="secondary">{discarding.label.detail}</Text>
              )}
            </View>
          ) : null}
        </Sheet>
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { paddingHorizontal: space.xxl },
  card: { backgroundColor: color.bg.surface, borderRadius: radius.card, padding: space.lg, gap: space.md },
  top: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  icon: { width: 44, height: 44, borderRadius: 12, backgroundColor: color.danger.bg, alignItems: 'center', justifyContent: 'center' },
  iconMuted: { backgroundColor: color.bg.canvas },
  flex: { flex: 1, gap: 2 },
  open: { gap: space.md },
  details: { gap: space.md, backgroundColor: color.bg.canvas, borderRadius: radius.button, padding: space.md },
  line: { gap: space.xxs },
  disclosure: { alignSelf: 'flex-start', marginLeft: -space.sm },
  actions: { gap: space.sm },
  sheetActions: { gap: space.sm },
  preview: { backgroundColor: color.bg.surface, borderRadius: radius.button, padding: space.md, gap: 2 },
});
