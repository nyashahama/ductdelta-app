import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';

import { describeError } from '@/api/errors';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { backToProfile, DetailIntro } from '@/features/me/ProfileDetails';
import { PhotoModal, PhotoViewer } from '@/features/capture/PhotoViewer';
import { NameplatePhoto } from '@/features/assets/NameplatePhoto';
import { useRefusedLabel } from '@/features/assets/useRefusedLabel';
import { CorrectServiceCheck } from '@/features/sync/CorrectServiceCheck';
import { cancellationJob, canRetry, changeForDisplay, describeProblem, readableFields, repairConflict, reportFields, serverCopy, serverMessage } from '@/features/sync/describeMutation';
import { isNewJob, useDisplayChanges, type DisplayChange } from '@/features/sync/displayChanges';
import { captureText, commonText, syncText } from '@/messages';
import { invalidateFor, useData } from '@/offline/DataProvider';
import { deleteFiles } from '@/offline/files';
import { useOnline } from '@/offline/network';
import type { OutboxRow, RetryOptions } from '@/offline/outbox';
import { refusedCheck } from '@/offline/repairCheck';
import type { UnitReplacement } from '@/offline/replaceUnit';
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

function SaveWithoutPhoto({ unit, fields, disabled, save }: {
  unit: UnitReplacement;
  fields: [string, string][];
  disabled: boolean;
  save: (unit: UnitReplacement) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const cancel = () => setConfirm(false);
  return <>
    <Button label={syncText.withoutPhoto} block disabled={disabled} onPress={() => setConfirm(true)} />
    <Sheet visible={confirm} title={syncText.confirmWithoutPhoto} onClose={cancel}
      subtitle={syncText.withoutPhotoHint} footer={
        <View style={styles.sheetActions}>
          <Button label={syncText.withoutPhoto} size="large" block disabled={disabled}
            testID="confirm-without-photo" onPress={() => { cancel(); save(unit); }} />
          <Button label={commonText.cancel} variant="secondary" size="large" block onPress={cancel} />
        </View>
      }>
      {unit.report && <Text variant="bodyStrong">{syncText.withoutPhotoReport}</Text>}
      <Details title={syncText.yourChange} fields={fields} />
    </Sheet>
  </>;
}

function ReviewPhoto({ row, kind }: { row: OutboxRow; kind: 'step' | 'visit' }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <Button label={captureText.viewPhoto(kind, 1)} variant="secondary" icon="image-outline" block onPress={() => setOpen(true)} />
    {open && <PhotoModal close={close}>
      <PhotoViewer title={kind === 'step' ? captureText.stepPhoto : captureText.visitPhoto} close={close}
        entries={[{ sessionId: row.resource_id, eventId: row.id, refused: true }]} />
    </PhotoModal>}
  </>;
}

function AttentionCard({ item, selected, retry, onRetry, onDiscard }: {
  item: DisplayChange;
  selected: boolean;
  retry: boolean;
  onRetry: (options?: RetryOptions) => Promise<boolean>;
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
  const check = refusedCheck(row);
  const showPlate = !!item.nameplate && !dependent && row.last_status_code === 404;
  const { photo } = useRefusedLabel(row, showPlate);
  const missing = item.nameplate && !dependent && (row.last_status_code === 410 || photo === null);
  const job = item.unit || item.heldSerial || conflict ? row.resource_id : cancellationJob(row);
  const jobButton = job ? <Button label={commonText.viewJob} iconRight="arrow-right" block
    onPress={() => router.dismissTo({ pathname: '/job/[id]', params: { id: job } })} /> : null;
  const problem = missing ? syncText.missingLabel
    : item.heldSerial ? syncText.reportNeedsUnit(item.heldSerial)
    : item.nameplate ? dependent ? syncText.waitingForLabel : describeProblem(row)
    : item.unit ? dependent ? syncText.unitHeld : syncText.unitDuplicate : describeProblem(row);
  const heldReport = item.unit?.report;
  const said = missing ? null : serverMessage(row.last_error);
  const change = changeForDisplay(row);
  const body = missing ? { ...change, nameplate_photo_key: null } : change;
  const endNote = row.path.endsWith('/abandon') && typeof body.note === 'string' && body.note.trim() ? body.note : null;
  const note = body.kind === 'note' ? label.detail : endNote;
  const correction = body.kind === 'correction' && row.path === `/v1/sessions/${row.resource_id}/events` ? label.detail : null;
  const report = row.path.endsWith('/close') ? reportFields(body.fix_record, dateTime) : [];
  const yours = open || missing ? (report.length ? report : readableFields(body, dateTime)) : [];

  async function copyDetails() {
    const text = note ?? correction ?? report.map(([label, value]) => `${label}: ${value}`).join('\n');
    if (!text) return;
    const { success, failed } = note ? syncText.copiedNote : correction ? syncText.copiedCorrection : syncText.copiedReport;
    try {
      const copied = await Clipboard.setStringAsync(text, { android: { isSensitive: true } });
      toast(copied ? success : failed, copied ? 'success' : 'warning');
    } catch {
      toast(failed, 'warning');
    }
  }
  function send(withoutPhoto?: UnitReplacement) {
    if (busy || !online) return;
    setBusy(true);
    void onRetry(withoutPhoto ? { withoutPhoto } : undefined).catch((error: unknown) => toast(describeError(error), 'warning')).finally(() => setBusy(false));
  }

  const retryButton = retry && !missing ? (
    <Button label={commonText.tryAgain} icon="refresh" loading={busy} disabled={!online} block testID="attention-retry"
      onPress={() => send()} />
  ) : null;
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
      <Text variant="body">{problem}</Text>
      {showPlate && photo === undefined && <Loading label={syncText.openingLabel} />}
      {photo && <NameplatePhoto uri={photo} closeLabel={captureText.closePhoto} />}
      {item.photo && <ReviewPhoto row={row} kind={item.photo} />}
      {(photo || item.photo) && retryButton}
      {check && <CorrectServiceCheck site={item.site} check={check} reviewed={row.body_json} online={online}
        save={correction => onRetry({ correction })}>
        <Details title={syncText.originalReport} fields={report} />
      </CorrectServiceCheck>}
      {missing && item.unit && <SaveWithoutPhoto unit={item.unit} fields={yours} disabled={busy || !online} save={send} />}
      <Button
        label={open ? commonText.hideDetails : commonText.showDetails}
        iconRight={open ? 'chevron-up' : 'chevron-down'}
        variant="quiet"
        expanded={open}
        onPress={() => setOpen(!open)}
        style={styles.disclosure}
        testID="attention-details"
      />
      {item.heldSerial && jobButton}
      {report.length > 0 && <Button label={syncText.copyReport} icon="content-copy" variant={item.heldSerial || check ? 'secondary' : 'primary'}
        block onPress={() => void copyDetails()} />}
      {open ? (
        <View style={styles.open}>
          <Text variant="footnote" tone="secondary">{syncText.savedHere(savedAt || dateTime(row.created_at))}</Text>
          {said && !conflict && said !== problem ? (
            <Text variant="footnote" tone="secondary" selectable>
              {syncText.serverSaid(said)}
            </Text>
          ) : null}
          {yours.length > 0 ? <Details title={syncText.yourChange} fields={yours} /> : null}
          {theirs.length > 0 ? <Details title={conflict ? syncText.confirmedReport : syncText.serverVersion} fields={theirs} /> : null}
        </View>
      ) : null}
      <View style={styles.actions}>
        {!showPlate && !item.photo && retryButton}
        {!item.heldSerial && jobButton}
        {!retry && correction ? <>
          {row.last_status_code === 409 && <Button label={commonText.openDiagnosis} iconRight="arrow-right" block
            onPress={() => router.dismissTo({ pathname: '/session/[id]', params: { id: row.resource_id } })} />}
          <Button label={syncText.copyCorrection} icon="content-copy" variant="secondary" block onPress={() => void copyDetails()} />
        </> : null}
        {!retry && note ? <Button label={syncText.copyNote} icon="content-copy" onPress={() => void copyDetails()} block /> : null}
        {heldReport ? (
          <Button label={syncText.reviewUnsentReport} icon="file-document-outline" variant="secondary" block
            onPress={() => router.replace({ pathname: '/sync/attention', params: { change: heldReport } })} />
        ) : (
          <Button label={item.unit ? syncText.discardSetup : body.kind === 'note' ? syncText.discardNote : syncText.discardChange}
            icon="delete-outline" variant="ghost" accessibilityHint={savedAt ? saved : undefined}
            disabled={busy} onPress={onDiscard} block testID="attention-discard" />
        )}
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
  const items = useDisplayChanges(attention);
  const discardingSite = discarding && items.find(item => item.row.id === discarding.row.id)?.site;
  // The form saves the link last. If the upload failed, open its remedy first.
  const selected = items.find(item => item.row.id === change);
  const first = selected?.nameplate ? selected.unit?.creation : change;
  const ordered = first ? [...items].sort((a, b) => Number(b.row.id === first) - Number(a.row.id === first)) : items;
  if (failed) return <StorageUnavailable retry={retryStorage} />;

  async function retry(row: OutboxRow, options?: RetryOptions) {
    const correcting = options && 'correction' in options;
    if (!await outbox.retry(row.id, options)) {
      if (!correcting) toast(options ? syncText.photoChanged : syncText.alreadyRetried, 'warning');
      return false;
    }
    await engine.refreshCounts();
    haptics.tap();
    toast(correcting ? syncText.corrected : syncText.retryQueued, 'info');
    void engine.trigger('manual');
    return true;
  }

  async function discard({ row, unit }: DisplayChange) {
    const files = await outbox.discard(row.id, unit);
    if (!files) {
      toast(syncText.noLongerRefused, 'warning');
      return;
    }
    deleteFiles(files);
    invalidateFor(queryClient, unit ? [
      { row: { path: '/v1/assets', resource_id: row.resource_id } },
      { row: { path: `/v1/jobs/${row.resource_id}`, resource_id: row.resource_id } },
    ] : [{ row }]);
    await engine.refreshCounts();
    haptics.warning();
    toast(unit ? syncText.setupDiscarded : syncText.discarded);
  }

  return (
    <>
      <TopBar title={syncText.needsAttention} onBack={backToProfile} />
      <Screen topInset={false} contentStyle={styles.screen} footer={loaded && !attention.length ? (
        <Button label={syncText.viewStatus} size="large" block onPress={() => router.replace('/sync')} />
      ) : undefined}>
        {!loaded ? <Loading label={syncText.loading} /> : attention.length === 0 ? (
          <DetailIntro title={syncText.nothingToReview} icon={rows.length ? 'cloud-upload-outline' : 'check-all'}
            tone={rows.length ? 'brand' : 'verified'} message={rows.length === 0 ? syncText.nothingQueued
              : syncText.notSynced(rows.length)} />
        ) : (
          <>
            {!items.every(item => item.nameplate || item.photo) &&
              <Text variant="body" tone="secondary">{syncText.refused}</Text>}
            {!online && items.some(item => item.nameplate || canRetry(item.row, attention))
              ? <Banner tone="offline">{syncText.reconnectRetry}</Banner> : null}
            {ordered.map(item => (
              <AttentionCard key={item.row.id} item={item} retry={canRetry(item.row, attention)}
                selected={item.row.id === first} onRetry={options => retry(item.row, options)} onDiscard={() => setDiscarding(item)} />
            ))}
          </>
        )}
        <Sheet
          visible={discarding !== null}
          onClose={() => setDiscarding(null)}
          title={discarding?.unit ? syncText.confirmDiscardSetup : syncText.confirmDiscard}
          subtitle={discarding?.unit ? syncText.discardSetupHint : discarding && isNewJob(discarding.row) ? syncText.discardJob
            : syncText.deleteAttachments}
          footer={
            <View style={styles.sheetActions}>
              <Button
                label={discarding?.unit ? syncText.discardSetup : syncText.discardChange}
                variant="danger"
                size="large"
                block
                onPress={() => {
                  setDiscarding(null);
                  if (discarding) {
                    void discard(discarding).catch((error: unknown) => toast(describeError(error), 'warning'));
                  }
                }}
                testID="confirm-discard"
              />
              <Button label={commonText.keep} variant="secondary" size="large" block onPress={() => setDiscarding(null)} />
            </View>
          }
        >
          {discarding ? (
            <View style={styles.preview} testID="discard-preview">
              <Text variant="headline">{discarding.label.title}</Text>
              {discardingSite && <Text variant="bodyStrong">{discardingSite}</Text>}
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
