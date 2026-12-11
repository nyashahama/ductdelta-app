import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { AssetPicker } from '@/features/assets/AssetPicker';
import { jobView } from '@/features/jobs/jobView';
import { useJob } from '@/features/jobs/queries';
import { useOutboxRows } from '@/offline/useOutbox';
import { useSubmit } from '@/features/jobs/useSubmit';
import { SyncBanner } from '@/features/sync/SyncBanner';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, color, Divider, EmptyState, Icon, ListRow, Loading, PressableScale, Screen, SectionHeader, Sheet, space, Tag, Text, useToast } from '@/ui';
import { equipmentName, jobStatusLook, relativeTime, sessionStatusLabel } from '@/ui/format';

export default function JobDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useJob(id);
  const { rows, loaded } = useOutboxRows();
  const online = useOnline();
  const submit = useSubmit();
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);

  const view = id ? jobView(id, query.data, query.error, rows) : null;
  if (!view) {
    if (query.isPending || !loaded) {
      return <Loading label="Loading job" />;
    }
    return (
      <Screen topInset={false}>
        <EmptyState icon="clipboard-alert-outline" title="Job not available" message={query.error ? describeError(query.error) : undefined} />
      </Screen>
    );
  }

  const { job, pendingAsset } = view;
  const asset = job.asset ?? null;
  const session = job.session ?? null;
  const status = view.pendingCancel
    ? ({ label: 'Cancelling', tone: 'neutral', icon: 'close-circle-outline' } as const)
    : jobStatusLook(view.pendingClose ? 'closed' : job.status);
  const open = (job.status === 'open' || job.status === 'in_progress') && !view.pendingClose && !view.pendingCancel;
  const waiting = view.local || view.pendingClose || view.pendingCancel;
  const unitName = equipmentName(asset) ?? (pendingAsset ? equipmentName(pendingAsset) : null);
  const hasUnit = !!asset || !!pendingAsset;
  const activeSession = session && (session.status === 'active' || session.status === 'concluded') ? session : null;

  async function chooseAsset(assetId: string) {
    setPicking(false);
    const mutation = uuidv7();
    const outcome = await submit({
      id: mutation,
      resourceId: job.id,
      method: 'PATCH',
      path: `/v1/jobs/${job.id}`,
      ifMatch: `"${job.version}"`,
      idempotencyKey: mutation,
      body: { asset_id: assetId },
    });
    if (outcome.state === 'applied') {
      toast('Unit added to the job');
      void query.refetch();
    } else if (outcome.state === 'rejected') {
      toast(outcome.message, 'warning');
    }
  }

  async function cancelJob() {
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
      });
      setConfirmCancel(false);
      if (outcome.state === 'rejected') {
        toast(outcome.message, 'warning');
      } else {
        toast(outcome.state === 'applied' ? 'Job cancelled' : 'Cancellation saved on this phone');
        router.back();
      }
    } finally {
      setBusy(false);
    }
  }

  let primary: { label: string; icon: 'camera-outline' | 'play' | 'arrow-right' | 'clipboard-check-outline' | 'file-document-outline'; onPress: () => void; disabled?: boolean } | null = null;
  if (open && !hasUnit) {
    primary = { label: 'Scan the nameplate', icon: 'camera-outline', onPress: () => router.push({ pathname: '/job/[id]/identify', params: { id: job.id } }) };
  } else if (open && activeSession?.status === 'concluded') {
    primary = { label: 'Close out job', icon: 'clipboard-check-outline', onPress: () => router.push({ pathname: '/session/[id]/close', params: { id: activeSession.id } }) };
  } else if (open && activeSession) {
    primary = { label: 'Resume diagnosis', icon: 'arrow-right', onPress: () => router.push({ pathname: '/session/[id]', params: { id: activeSession.id } }) };
  } else if (open && hasUnit) {
    primary = {
      label: online ? 'Start diagnosis' : 'Diagnosis needs a connection',
      icon: 'play',
      disabled: !online || view.local || !!pendingAsset,
      onPress: () => router.push({ pathname: '/job/[id]/start', params: { id: job.id } }),
    };
  } else if (job.fix_record_id) {
    const fixId = job.fix_record_id;
    primary = { label: 'View fix record', icon: 'file-document-outline', onPress: () => router.push({ pathname: '/fix/[id]', params: { id: fixId } }) };
  }

  return (
    <>
      <Stack.Screen options={{ title: unitName ?? 'Job' }} />
      <Screen
        topInset={false}
        refreshing={query.isRefetching}
        onRefresh={() => void query.refetch()}
        footer={primary ? <Button label={primary.label} icon={primary.icon} size="large" block disabled={primary.disabled} onPress={primary.onPress} testID="job-primary" /> : undefined}
      >
        <SyncBanner />
        <Animated.View entering={FadeIn.duration(200)} style={styles.head}>
          <View style={styles.kicker}>
            <Tag label={status.label} tone={status.tone} icon={status.icon} />
            {waiting ? <Tag label="Waiting to send" tone="dark" icon="cloud-upload-outline" /> : null}
            <Text variant="footnote" tone="muted">
              Opened {relativeTime(job.opened_at).toLowerCase()}
            </Text>
          </View>
          <Text variant="title1" accessibilityRole="header">{job.reported_fault || 'No fault reported'}</Text>
          {view.local ? (
            <Text variant="callout" tone="secondary">
              Saved on this phone. Your team sees it once it sends.
            </Text>
          ) : null}
        </Animated.View>

        {view.offlineCopy ? (
          <Banner tone="info" icon="cloud-off-outline">
            {`Showing the copy saved ${relativeTime(view.offlineCopy).toLowerCase()}.`}
          </Banner>
        ) : null}

        <SectionHeader title="Unit" />
        {asset ? (
          <Card tone="outline" onPress={() => router.push({ pathname: '/asset/[id]', params: { id: asset.id } })} accessibilityLabel={`${unitName}. Open service history`}>
            <View style={styles.unitRow}>
              <View style={styles.unitIcon}>
                <Icon name="hvac" size={28} tint={color.action.primary} />
              </View>
              <View style={styles.unitText}>
                <Text variant="headline">{unitName}</Text>
                <Text variant="subhead" tone="secondary">
                  {[asset.site_name, asset.serial ? `S/N ${asset.serial}` : null].filter(Boolean).join(' · ') || 'No serial recorded'}
                </Text>
              </View>
              <Icon name="chevron-right" size={22} tint={color.text.muted} />
            </View>
            <View style={styles.specs}>
              {asset.refrigerant ? <Tag label={asset.refrigerant} icon="snowflake" /> : null}
              {asset.voltage ? <Tag label={asset.voltage} icon="lightning-bolt" /> : null}
              {asset.has_manuals ? <Tag label="Manual on file" tone="verified" icon="book-open-variant" /> : <Tag label="No manual on file" tone="unverified" icon="alert-outline" dashed />}
            </View>
            <Divider />
            <Text variant="subhead" tone="action" style={styles.history}>
              Service history
            </Text>
          </Card>
        ) : pendingAsset ? (
          <Card tone="outline">
            <View style={styles.unitRow}>
              <View style={styles.unitIcon}><Icon name="hvac" size={28} tint={color.action.primary} /></View>
              <View style={styles.unitText}>
                <Text variant="headline">{unitName}</Text>
                <Text variant="subhead" tone="secondary">
                  {pendingAsset.serial ? `S/N ${pendingAsset.serial}` : 'Saved on this phone'}
                </Text>
              </View>
            </View>
            <View style={styles.pendingTag}><Tag label="Waiting to send" tone="dark" icon="cloud-upload-outline" /></View>
          </Card>
        ) : open ? (
          <Card style={styles.identify}>
            <View style={styles.identifyIcon}>
              <Icon name="text-recognition" size={30} tint={color.action.primary} />
            </View>
            <Text variant="headline">Identify the unit</Text>
            <Text variant="callout" tone="secondary">
              Scan the nameplate to read the make, model and serial number.
            </Text>
            <Button label="Choose a unit already on file" variant="ghost" icon="format-list-bulleted" onPress={() => setPicking(true)} testID="choose-asset" />
          </Card>
        ) : (
          <Text variant="callout" tone="secondary">
            No unit recorded.
          </Text>
        )}

        {session ? (
          <>
            <SectionHeader title="Diagnosis" />
            <Card
              tone="outline"
              onPress={
                session.status === 'active' || session.status === 'concluded'
                  ? () => router.push({ pathname: '/session/[id]', params: { id: session.id } })
                  : undefined
              }
              accessibilityLabel={sessionStatusLabel(session.status)}
            >
              <View style={styles.unitRow}>
                <View style={[styles.unitIcon, { backgroundColor: color.bg.sunken }]}>
                  <Icon name="stethoscope" size={26} tint={color.text.secondary} />
                </View>
                <View style={styles.unitText}>
                  <Text variant="headline">{sessionStatusLabel(session.status)}</Text>
                  <Text variant="subhead" tone="secondary">
                    {session.step_count ? `${session.step_count} ${session.step_count === 1 ? 'step' : 'steps'}` : 'Started'} · {relativeTime(session.created_at)}
                  </Text>
                </View>
                {session.status === 'active' || session.status === 'concluded' ? <Icon name="chevron-right" size={22} tint={color.text.muted} /> : null}
              </View>
            </Card>
          </>
        ) : null}

        {open && !activeSession && (hasUnit || (!session && !view.local)) ? (
          <View>
            <PressableScale accessibilityRole="button" accessibilityLabel="Manage job" accessibilityState={{ expanded: showActions }} onPress={() => setShowActions(!showActions)} style={styles.manage}>
              <Text variant="bodyStrong" tone="secondary">Manage job</Text>
              <Icon name={showActions ? 'chevron-up' : 'chevron-down'} size={20} tint={color.text.secondary} />
            </PressableScale>
            {showActions ? (
              <>
                {hasUnit ? (
                  <>
                    <ListRow icon="clipboard-check-outline" title="Close without a diagnosis" subtitle="Record what you found and did yourself" onPress={() => router.push({ pathname: '/job/[id]/close', params: { id: job.id } })} testID="close-without-session" />
                    <ListRow icon="swap-horizontal" title="Change unit" onPress={() => setPicking(true)} />
                  </>
                ) : null}
                {!session && !view.local ? <ListRow icon="close-circle-outline" title="Cancel job" danger onPress={() => setConfirmCancel(true)} /> : null}
              </>
            ) : null}
          </View>
        ) : null}
      </Screen>

      <AssetPicker visible={picking} onClose={() => setPicking(false)} onPick={(a) => void chooseAsset(a.id)} onScan={() => {
        setPicking(false);
        router.push({ pathname: '/job/[id]/identify', params: { id: job.id } });
      }} />

      <Sheet
        visible={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title="Cancel this job?"
        subtitle="Use this when the job is not needed. To record work you did, close the job instead."
        footer={
          <>
            <Button label="Cancel job" variant="danger" size="large" block loading={busy} onPress={cancelJob} testID="confirm-cancel" />
            <Button label="Keep job" variant="ghost" size="large" block onPress={() => setConfirmCancel(false)} />
          </>
        }
      >
        <View />
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  manage: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, minHeight: 52, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border.subtle },
  head: { gap: space.sm, paddingTop: space.xs },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  unitRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  unitIcon: { width: 52, height: 52, borderRadius: 14, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  unitText: { flex: 1, gap: 2 },
  specs: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingVertical: space.md },
  history: { fontWeight: '700', paddingTop: space.md },
  pendingTag: { paddingTop: space.md },
  identify: { gap: space.sm, alignItems: 'flex-start', backgroundColor: color.info.bg, borderWidth: 1, borderColor: color.info.border },
  identifyIcon: { width: 52, height: 52, borderRadius: 14, backgroundColor: color.bg.canvas, alignItems: 'center', justifyContent: 'center', marginBottom: space.xs },
});
