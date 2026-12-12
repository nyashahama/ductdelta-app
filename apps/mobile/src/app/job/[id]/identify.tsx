import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, FadeInDown, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError } from '@/api/errors';
import { identifyAsset } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { AssetIdentification, JobDetail } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { matchesScan } from '@/features/assets/identification';
import { useSiteDraft } from '@/features/assets/siteDraft';
import { SitePicker, type SiteChoice } from '@/features/assets/SitePicker';
import { FramedCamera } from '@/features/capture/FramedCamera';
import { uploadNow, type CapturedPhoto } from '@/features/capture/photo';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { useSubmit } from '@/features/jobs/useSubmit';
import type { UnitPreview } from '@/offline/outbox';
import { useData } from '@/offline/DataProvider';
import { useOnline } from '@/offline/network';
import { Banner, Button, Card, color, haptics, IconButton, Screen, SectionHeader, space, Tag, Text, TextField, useToast } from '@/ui';
import { equipmentName } from '@/ui/format';

type Phase =
  | { step: 'camera' }
  | { step: 'reading'; photo: CapturedPhoto }
  | { step: 'review'; photo: CapturedPhoto | null; photoKey: string | null; result: AssetIdentification | null; note: string | null; attempt: number };

/** Confidence below this is shown as "check this" (design/09-interaction.md UC4). */
const confident = 0.8;

export default function Identify() {
  const { id, mode } = useLocalSearchParams<{ id: string; mode?: 'manual' }>();
  const initialSite = useSiteDraft(id);
  const api = useApi();
  const online = useOnline();
  const { view, blocked } = useJobScreen(id, 'identify');
  const [phase, setPhase] = useState<Phase>(() => mode === 'manual'
    ? { step: 'review', photo: null, photoKey: null, result: null, note: null, attempt: 0 }
    : { step: 'camera' });
  const [stage, setStage] = useState<'upload' | 'read'>('upload');
  const abort = useRef<AbortController | null>(null);
  const attempts = useRef(0);

  useEffect(() => () => abort.current?.abort(), []);

  function review(next: Omit<Extract<Phase, { step: 'review' }>, 'step' | 'attempt'>) {
    attempts.current += 1;
    setPhase({ step: 'review', attempt: attempts.current, ...next });
  }

  async function read(photo: CapturedPhoto) {
    if (!online) {
      review({ photo, photoKey: null, result: null, note: 'You are offline. Type the details from the nameplate. The photo sends with them.' });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setPhase({ step: 'reading', photo });
    setStage('upload');
    let key: string | null = null;
    try {
      key = await uploadNow(api, photo, controller.signal);
      setStage('read');
      const result = await identifyAsset(api, key, initialSite?.kind === 'existing' ? initialSite.id : undefined);
      if (controller.signal.aborted) {
        return;
      }
      haptics.success();
      review({ photo, photoKey: key, result, note: null });
    } catch (e) {
      if (controller.signal.aborted) {
        return;
      }
      haptics.warning();
      review({ photo, photoKey: key, result: null, note: `${describeError(e)} Type the details from the nameplate instead.` });
    }
  }

  if (!view) return blocked;

  if (phase.step === 'camera') {
    return (
      <FramedCamera
        title="Scan nameplate"
        hint="Fit the full label inside the frame"
        manualLabel="Type the details"
        detail="DuctDelta reads the make, model and serial from a photo of the nameplate."
        aspect={1.61}
        layout="nameplate"
        onCaptured={(photo) => void read(photo)}
        onManual={() => review({ photo: null, photoKey: null, result: null, note: null })}
        onClose={() => router.back()}
      />
    );
  }

  if (phase.step === 'reading') {
    return (
      <Reading
        photo={phase.photo}
        stage={stage}
        onCancel={() => {
          abort.current?.abort();
          setPhase({ step: 'camera' });
        }}
      />
    );
  }

  return <Review key={phase.attempt} job={view.job} initialSite={initialSite} {...phase} onRetake={() => setPhase({ step: 'camera' })} />;
}

function Reading({ photo, stage, onCancel }: { photo: CapturedPhoto; stage: 'upload' | 'read'; onCancel: () => void }) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const sweep = useSharedValue(0);
  useEffect(() => {
    sweep.set(reduceMotion ? 0.5 : withRepeat(withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.quad) }), -1, true));
  }, [sweep, reduceMotion]);
  const line = useAnimatedStyle(() => ({ top: `${8 + sweep.value * 84}%` }));
  return (
    <View style={styles.reading}>
      <Image source={{ uri: photo.previewUri }} style={StyleSheet.absoluteFill} contentFit="cover" />
      <View style={[StyleSheet.absoluteFill, styles.readingVeil]} />
      <Animated.View style={[styles.scanLine, line]} />
      <View style={[styles.readingBar, { paddingBottom: insets.bottom + space.xl }]}>
        <Animated.View key={stage} entering={FadeInDown.duration(240).reduceMotion(ReduceMotion.System)} style={styles.readingText}>
          <Text variant="title2" tone="inverse" align="center" accessibilityLiveRegion="polite">
            {stage === 'upload' ? 'Sending photo…' : 'Reading the nameplate…'}
          </Text>
          <Text variant="callout" tone="inverse" align="center" style={styles.soft}>
            {stage === 'upload' ? 'This takes a few seconds on a slow connection.' : 'Finding the make, model, serial and refrigerant.'}
          </Text>
        </Animated.View>
        <Button label="Cancel" variant="secondary" onPress={onCancel} />
      </View>
    </View>
  );
}

function Review({
  job,
  photo,
  photoKey,
  result,
  note,
  onRetake,
  initialSite,
}: Extract<Phase, { step: 'review' }> & { job: JobDetail; onRetake: () => void; initialSite: SiteChoice | null }) {
  const insets = useSafeAreaInsets();
  const { outbox } = useData();
  const submit = useSubmit();
  const toast = useToast();
  const f = result?.fields;
  const [make, setMake] = useState(f?.manufacturer.value ?? '');
  const [model, setModel] = useState(f?.model.value ?? '');
  const [serial, setSerial] = useState(f?.serial.value ?? '');
  const [refrigerant, setRefrigerant] = useState(f?.refrigerant.value ?? '');
  const [voltage, setVoltage] = useState(f?.voltage.value ?? '');
  const [site, setSite] = useState(initialSite);
  const matched = matchesScan(f, make, model) ? result?.equipment_model : null;
  const [existing, setExisting] = useState(result?.existing_asset ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const created = useRef<{ siteId?: string; assetId?: string }>({});

  function flag(field: keyof NonNullable<typeof f>, value: string): string | null {
    const read = f?.[field];
    if (!read) {
      return null;
    }
    if (!read.value) {
      return value ? null : 'Not found';
    }
    return read.confidence < confident && value === read.value ? 'Check this' : null;
  }

  async function assign(unit: UnitPreview): Promise<boolean> {
    const mutation = uuidv7();
    const outcome = await submit({
      id: mutation,
      resourceId: job.id,
      method: 'PATCH',
      path: `/v1/jobs/${job.id}`,
      ifMatch: `"${job.version}"`,
      idempotencyKey: mutation,
      body: { asset_id: unit.id },
      unitPreview: unit,
    });
    if (outcome.state === 'rejected') {
      setError(outcome.message);
      haptics.error();
      return false;
    }
    if (outcome.state === 'applied') {
      toast('Unit added to the job');
    }
    return true;
  }

  async function useExisting() {
    if (!existing) {
      return;
    }
    setSaving(true);
    try {
      if (await assign(existing)) {
        router.back();
      }
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!site || !make.trim() || !model.trim()) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // A retry after a rejected assignment must not queue the site or unit twice.
      let siteId = site.kind === 'existing' ? site.id : created.current.siteId;
      if (!siteId) {
        siteId = uuidv7();
        await outbox.enqueue({ id: uuidv7(), resourceId: siteId, method: 'POST', path: '/v1/sites', body: { id: siteId, name: site.name, address: site.address } });
        created.current.siteId = siteId;
      }
      let assetId = created.current.assetId;
      if (!assetId) {
        assetId = uuidv7();
        await outbox.enqueue({
          id: uuidv7(),
          resourceId: assetId,
          method: 'POST',
          path: '/v1/assets',
          body: {
            id: assetId,
            site_id: siteId,
            manufacturer_text: make.trim(),
            model_text: model.trim(),
            serial: serial.trim() || null,
            refrigerant: refrigerant.trim() || null,
            voltage: voltage.trim() || null,
            equipment_model_id: matched?.id ?? null,
            nameplate_photo_key: photoKey ?? (photo ? photo.localRef : null),
          },
          attachments: photo && !photoKey ? [photo] : [],
        });
        created.current.assetId = assetId;
      }
      if (await assign({
        id: assetId, manufacturer_text: make.trim(), model_text: model.trim(), site_name: site.name,
        serial: serial.trim() || null, refrigerant: refrigerant.trim() || null, voltage: voltage.trim() || null,
      })) {
        router.back();
      }
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  const ready = !!site && !!make.trim() && !!model.trim();
  return (
    <View style={styles.reviewRoot}>
      <View style={[styles.reviewHeader, { paddingTop: insets.top + space.xs }]}>
        <IconButton icon="arrow-left" label="Close" onPress={() => router.back()} />
        <Text variant="headline">{photo ? 'Nameplate' : (initialSite?.name ?? 'Equipment')}</Text>
        <View style={styles.spacer48} />
      </View>
      <Screen
        topInset={false}
        footer={
          existing ? undefined : (
            <>
              <Button label={photo ? 'Confirm equipment' : 'Save equipment'} size="large" block loading={saving} disabled={!ready} onPress={save} testID="save-unit" />
              <Button label={photo ? 'Retake photo' : 'Scan nameplate'} variant="quiet" block onPress={onRetake} disabled={saving} />
            </>
          )
        }
      >
        <Text variant="display" accessibilityRole="header">{photo ? 'Check the scan' : 'Enter unit details'}</Text>
        {matched ? <Tag label="Model matched" tone="verified" icon="check" /> : null}
        {photo ? (
          <Image source={{ uri: photo.previewUri }} style={styles.thumb} contentFit="cover" accessibilityLabel="Nameplate photo" />
        ) : null}

        {note ? <Banner tone="unverified">{note}</Banner> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}

        {existing ? (
          <Animated.View entering={FadeInDown.duration(260).reduceMotion(ReduceMotion.System)}>
            <Card style={styles.existing}>
              <Tag label="Already on file" tone="verified" icon="check-decagram" />
              <Text variant="title3">{equipmentName(existing)}</Text>
              <Text variant="callout" tone="secondary">
                {[existing.site_name, existing.serial ? `S/N ${existing.serial}` : null].filter(Boolean).join(' · ')}
              </Text>
              <Button label="Use this unit" icon="check" size="large" block loading={saving} onPress={useExisting} testID="use-existing" />
              <Button label="It is a different unit" variant="ghost" block onPress={() => setExisting(null)} />
            </Card>
          </Animated.View>
        ) : (
          <>
            <TextField label="Manufacturer" value={make} onChangeText={setMake} flag={flag('manufacturer', make)} maxLength={100} autoCapitalize="words" testID="make" />
            <TextField label="Model" value={model} onChangeText={setModel} flag={flag('model', model)} maxLength={100} autoCapitalize="characters" autoCorrect={false} testID="model" />
            <TextField label="Serial number" value={serial} onChangeText={setSerial} flag={flag('serial', serial)} maxLength={100} autoCapitalize="characters" autoCorrect={false} testID="serial" />
            <View style={styles.pair}>
              <View style={styles.flex}>
                <TextField label="Refrigerant" value={refrigerant} onChangeText={setRefrigerant} flag={flag('refrigerant', refrigerant)} maxLength={20} autoCapitalize="characters" autoCorrect={false} placeholder="R-410A" />
              </View>
              <View style={styles.flex}>
                <TextField label="Power supply" value={voltage} onChangeText={setVoltage} flag={flag('voltage', voltage)} maxLength={40} autoCorrect={false} placeholder="208-230/1/60" />
              </View>
            </View>
            {result ? (
              matched ? (
                <Tag label={`Matches ${matched.manufacturer} ${matched.family} in the library`} tone="verified" icon="book-open-variant" />
              ) : (
                <Tag label={result.equipment_model ? "Details changed · Match checked on save" : "No library match found"} tone="unverified" icon="book-off-outline" dashed />
              )
            ) : null}
            <SectionHeader title="Site" />
            <SitePicker value={site} onChange={setSite} />
          </>
        )}
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  reading: { flex: 1, backgroundColor: '#050806' },
  readingVeil: { backgroundColor: 'rgba(5, 8, 6, 0.55)' },
  scanLine: {
    position: 'absolute',
    left: space.xl,
    right: space.xl,
    height: 3,
    borderRadius: 2,
    backgroundColor: '#7CE0A8',
    shadowColor: '#7CE0A8',
    shadowOpacity: 0.9,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 0 },
  },
  readingBar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: space.xxl, gap: space.xl, alignItems: 'center' },
  readingText: { gap: space.xs },
  soft: { opacity: 0.86 },
  reviewRoot: { flex: 1, backgroundColor: color.bg.canvas },
  reviewHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.sm, paddingBottom: space.xs },
  spacer48: { width: 48 },
  thumb: { width: '100%', height: 136, borderRadius: 16, backgroundColor: color.bg.sunken },
  existing: { gap: space.sm, backgroundColor: color.verified.bg },
  pair: { flexDirection: 'row', gap: space.md },
  flex: { flex: 1 },
});
