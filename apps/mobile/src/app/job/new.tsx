import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View, type ScrollViewInstance, type ViewInstance } from 'react-native';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { SitePicker } from '@/features/assets/SitePicker';
import { DraftExitSheet } from '@/features/DraftExitSheet';
import { DraftRetry } from '@/features/DraftRetry';
import { useDraftExit } from '@/features/useDraftExit';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useNewJobDraft } from '@/features/jobs/useNewJobDraft';
import { useSubmit } from '@/features/jobs/useSubmit';
import { useData } from '@/offline/DataProvider';
import type { NewJobDraft } from '@/offline/siteDrafts';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, Divider, Icon, ListRow, Loading, PressableScale, Screen, Sheet, space, Text, TextField, type IconName } from '@/ui';

const faultLimit = 2000;
const quickFaults: [string, IconName][] = [['Not cooling', 'thermometer'], ['Poor airflow', 'pulse'], ['Unusual noise', 'waveform']];

export default function NewJob() {
  const saved = useNewJobDraft('form');
  if (saved.isPending) return <Loading label="Opening job form" />;
  if (saved.isError) return <StorageUnavailable retry={() => void saved.refetch()} />;
  return <JobForm initial={saved.data} />;
}

function JobForm({ initial }: { initial: NewJobDraft | null }) {
  const { cache } = useData();
  const submit = useSubmit();
  const creating = useRef(false);
  const scroll = useRef<ScrollViewInstance>(null);
  const issueField = useRef<ViewInstance>(null);
  const queries = useQueryClient();
  const online = useOnline();
  const { width, fontScale } = useWindowDimensions();
  const textWidth = width / fontScale;
  const compact = textWidth < 300;
  const [draft, setDraft] = useState<NewJobDraft>(() => initial ?? { id: uuidv7(), fault: '', site: null });
  const { site, fault, id } = draft;
  const latest = useRef(draft);
  const [restored, setRestored] = useState(!!initial);
  const [confirm, setConfirm] = useState(false);
  const [status, setStatus] = useState<'clean' | 'saving' | 'saved' | 'failed'>(initial ? 'saved' : 'clean');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const exit = useDraftExit(draft, status, () => setStatus('clean'));
  const reports = fault ? fault.split('\n') : [];

  function change(fields: Partial<Pick<NewJobDraft, 'site' | 'fault'>>) {
    if (creating.current) return;
    const next = { ...latest.current, ...fields };
    latest.current = next;
    setDraft(next);
    setError(null);
    setStatus('saving');
    void cache.saveNewJobDraft(next).catch(() => false).then(ok => {
      if (latest.current === next) setStatus(ok ? (next.site || next.fault.trim() ? 'saved' : 'clean') : 'failed');
    });
  }

  async function discard() {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    const removed = await cache.saveNewJobDraft({ id, site: null, fault: '' }).catch(() => false);
    if (removed) {
      latest.current = { id: uuidv7(), fault: '', site: null };
      setDraft(latest.current);
      setRestored(false);
      setStatus('clean');
      setError(null);
    } else setError('Could not discard this draft. Try again.');
    creating.current = false;
    setBusy(false);
    setConfirm(false);
  }

  function toggleReport(label: string) {
    const next = [...reports];
    const selected = next.indexOf(label);
    if (selected < 0) next.push(label);
    else next.splice(selected, 1);
    const issue = next.join('\n');
    if (issue.length > faultLimit) {
      setError('Shorten the issue to fit 2,000 characters before adding a report.');
      return;
    }
    change({ fault: issue });
  }

  async function create() {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    const { id, fault, site } = latest.current;
    const reported = fault.trim();
    try {
      const outcome = await submit({
        id, resourceId: id, method: 'POST', path: '/v1/jobs', siteDraft: site,
        body: reported ? { id, reported_fault: reported } : { id },
      });
      if (outcome?.state === 'rejected') {
        setError(outcome.message);
        return;
      }
      if (site) void queries.invalidateQueries({ queryKey: ['site-drafts'] });
      if (!outcome) return;
      // The outbox now owns these changes, even if autosave failed.
      setStatus('clean');
      exit.allowExit();
      router.replace({ pathname: '/job/[id]', params: { id } });
    } catch (e) {
      setError(describeError(e));
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  return (
    <Screen topInset={false} contentStyle={compact && styles.compact} scrollProps={{ ref: scroll, field: issueField }} footer={
      <>
        {status === 'failed' && <DraftRetry retry={() => change({})} />}
        <Button label={online ? 'Create job' : 'Create job offline'} size="large" block loading={busy} onPress={create} testID="create-job" />
      </>
    }>
      {restored ? (
        <View style={styles.heading}>
          <Text variant={compact ? 'headline' : 'title2'} accessibilityRole="header">Job draft</Text>
          <Button label="Start over" variant="quiet" onPress={() => setConfirm(true)} disabled={busy} />
        </View>
      ) : !compact ? (
        <Text variant={textWidth < 360 ? 'title2' : 'display'} accessibilityRole="header">What’s happening?</Text>
      ) : null}
      <View style={styles.site}>
        <Text variant="subhead" tone="secondary">Site · optional</Text>
        <SitePicker value={site} onChange={site => change({ site })} onClear={() => change({ site: null })} disabled={busy} />
        {site && !restored && <Text variant="footnote" tone="secondary">Saved on this phone with the job until you link equipment.</Text>}
      </View>
      <TextField
        label="Reported issue"
        testID="reported-fault"
        value={fault}
        onChangeText={text => change({ fault: text })}
        editable={!busy}
        placeholder="Describe what the customer reported"
        multiline
        maxLength={faultLimit}
        fieldRef={issueField}
        hint={status === 'saving' ? 'Saving draft…' : status === 'saved' ? 'Draft saved on this phone' : 'Drafts stay on this phone'}
        error={status === 'failed' ? 'Keep this form open and check the free space on your phone.' : null}
        style={[styles.fault, compact && styles.compactFault]}
      />
      {!online && <Banner tone="offline">Create the job to send it when you reconnect.</Banner>}
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <View>
        <Text variant="subhead" tone="secondary">Common reports</Text>
        {quickFaults.map(([label, icon]) => {
          const checked = reports.includes(label);
          return (
            <View key={label}>
              <PressableScale accessibilityRole="checkbox" aria-checked={checked} accessibilityLabel={label}
                disabled={busy} onPress={() => toggleReport(label)}>
                <ListRow title={label} icon={icon}
                  trailing={<Icon name={checked ? 'check' : 'plus'} tint={checked ? color.action.primary : color.text.muted} size={22} />} />
              </PressableScale>
              <Divider />
            </View>
          );
        })}
      </View>
      <DraftExitSheet name="job draft" exit={exit} />
      <Sheet visible={confirm} title="Discard this draft?" subtitle="This removes the site choice and issue from this form."
        onClose={() => setConfirm(false)}>
        <Button label="Discard draft" variant="danger" onPress={discard} loading={busy} />
        <Button label="Keep draft" variant="quiet" onPress={() => setConfirm(false)} disabled={busy} />
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  compact: { paddingTop: space.sm, gap: space.sm },
  compactFault: { paddingTop: space.xs, paddingBottom: space.xs },
  heading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' },
  site: { gap: space.sm },
  fault: { minHeight: 86, backgroundColor: color.bg.surface, borderColor: color.border.subtle },
});
