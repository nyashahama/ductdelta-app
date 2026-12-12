import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, Modal, StyleSheet, useWindowDimensions, View, type TextInputInstance } from 'react-native';
import Animated, { Easing, FadeInDown, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError } from '@/api/errors';
import { identifyAsset } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import type { AssetIdentification, JobDetail } from '@/api/schemas';
import { useApi } from '@/auth/session';
import { MatchingUnit } from '@/features/assets/MatchingUnit';
import { NameplatePhoto } from '@/features/assets/NameplatePhoto';
import { matchesScan } from '@/features/assets/identification';
import { useMatchingUnit } from '@/features/assets/useMatchingUnit';
import { StorageUnavailable } from '@/features/RecordUnavailable';
import { useSiteDrafts } from '@/features/assets/siteDraft';
import { SitePicker, type SiteChoice } from '@/features/assets/SitePicker';
import { FramedCamera } from '@/features/capture/FramedCamera';
import { useTemporaryPhotos } from '@/features/capture/useTemporaryPhotos';
import { uploadNow, type CapturedPhoto } from '@/features/capture/photo';
import { useJobScreen } from '@/features/jobs/useJobScreen';
import { useSubmit } from '@/features/jobs/useSubmit';
import type { Submission, UnitPreview } from '@/offline/outbox';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, haptics, IconButton, Loading, Screen, SectionHeader, space, Tag, Text, TextField, useToast } from '@/ui';

type TypedDetails = { make: string; model: string; serial: string; refrigerant: string; voltage: string };
type Retake = { site?: SiteChoice | null; typed?: TypedDetails };
type Scan = {
  photo: CapturedPhoto | null;
  photoKey: string | null;
  result: AssetIdentification | null;
  note: string | null;
};
const manual: Scan = { photo: null, photoKey: null, result: null, note: null };

/** Confidence below this is shown as "check this" (design/09-interaction.md UC4). */
const confident = 0.8;

export default function Identify() {
  const { id, mode } = useLocalSearchParams<{ id: string; mode?: 'manual' }>();
  const sites = useSiteDrafts();
  const initialSite = sites.data?.[id] ?? null;
  const api = useApi();
  const online = useOnline();
  const [saving, setSaving] = useState(false);
  const { view, blocked } = useJobScreen(id, saving ? undefined : 'identify');
  const dismiss = () => router.dismissTo({ pathname: '/job/[id]', params: { id } });
  const [form, setForm] = useState<(Scan & Retake) | null>(mode === 'manual' ? manual : null);
  const [capture, setCapture] = useState<(Retake & { photo?: CapturedPhoto }) | null>(mode === 'manual' ? null : {});
  const [stage, setStage] = useState<'upload' | 'read'>('upload');
  // Keep both photos until the new scan replaces the old one or the technician cancels.
  useTemporaryPhotos([form?.photo, capture?.photo].filter((photo): photo is CapturedPhoto => !!photo));
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  function review(next: Scan) {
    setForm({ ...next, site: capture?.site, typed: capture?.typed });
    setCapture(null);
  }

  function cancelCapture() {
    abort.current?.abort();
    if (form) setCapture(null);
    else if (capture?.photo) setCapture({});
    else dismiss();
  }

  async function read(photo: CapturedPhoto) {
    if (!online) {
      review({ photo, photoKey: null, result: null, note: 'You are offline. Type the details from the nameplate. The photo sends with them.' });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setCapture({ ...capture, photo });
    setStage('upload');
    let key: string | null = null;
    try {
      key = await uploadNow(api, photo, controller.signal);
      if (controller.signal.aborted) return;
      setStage('read');
      const site = capture?.site ?? initialSite;
      const result = await identifyAsset(api, key, site?.kind === 'existing' ? site.id : undefined, controller.signal);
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
  if (sites.isPending) return <Loading label="Checking site" />;
  if (sites.isError && !sites.data) return <StorageUnavailable retry={() => void sites.refetch()} />;

  const camera = !capture ? null : capture.photo ? (
    <Reading photo={capture.photo} stage={stage} onCancel={cancelCapture} />
  ) : (
    <FramedCamera
      title="Scan nameplate"
      hint="Fit the full label inside the frame"
      manualLabel={form ? 'Back to details' : 'Type the details'}
      detail="DuctDelta reads the make, model and serial from a photo of the nameplate."
      aspect={1.61}
      layout="nameplate"
      onCaptured={(photo) => void read(photo)}
      onManual={form ? cancelCapture : () => review(manual)}
      onClose={cancelCapture}
    />
  );

  if (!form) return camera;
  return (
    <>
      <Review key={form.photo?.localRef ?? 'manual'} job={view.job} initialSite={form.site ?? initialSite} {...form}
        saving={saving} setSaving={setSaving} dismiss={dismiss} onRetake={setCapture} />
      {camera ? (
        <Modal visible animationType="slide" presentationStyle="fullScreen" statusBarTranslucent onRequestClose={cancelCapture}>
          {camera}
        </Modal>
      ) : null}
    </>
  );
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
      <Image source={{ uri: photo.previewUri }} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityLabel="Nameplate photo" />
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
  typed,
  saving,
  setSaving,
  dismiss,
}: Scan & {
  job: JobDetail; onRetake: (details: Retake) => void; typed?: TypedDetails; initialSite: SiteChoice | null;
  saving: boolean; setSaving: (busy: boolean) => void; dismiss: () => void;
}) {
  const insets = useSafeAreaInsets();
  const submit = useSubmit();
  const toast = useToast();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width / fontScale < 348;
  const f = result?.fields;
  const [make, setMake] = useState(typed?.make.trim() || f?.manufacturer.value || '');
  const [model, setModel] = useState(typed?.model.trim() || f?.model.value || '');
  const [serial, setSerial] = useState(typed?.serial.trim() || f?.serial.value || '');
  const [refrigerant, setRefrigerant] = useState(typed?.refrigerant.trim() || f?.refrigerant.value || '');
  const [voltage, setVoltage] = useState(typed?.voltage.trim() || f?.voltage.value || '');
  const makeInput = useRef<TextInputInstance>(null);
  const modelInput = useRef<TextInputInstance>(null);
  const [site, setSite] = useState(initialSite);
  const matched = matchesScan(f, make, model) ? result?.equipment_model : null;
  const { checking, match } = useMatchingUnit(make, serial, result);
  const [reviewedMatch, setReviewedMatch] = useState(() =>
    result?.existing_asset && result.fields.manufacturer.value === make && result.fields.serial.value === serial
      ? { asset: result.existing_asset, saved: false } : null);
  const existing = reviewedMatch?.asset;
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  function retake() {
    Keyboard.dismiss();
    // Fill gaps in typed details. A replacement photo starts a new read and
    // must never inherit a serial or other values from the previous photo.
    onRetake({ site, typed: photo ? undefined : { make, model, serial, refrigerant, voltage } });
  }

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

  async function assign(unit: UnitPreview, before: Submission['before'] = []) {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const mutation = uuidv7();
      const outcome = await submit({
        before, id: mutation, resourceId: job.id, method: 'PATCH', path: `/v1/jobs/${job.id}`,
        ifMatch: `"${job.version}"`, idempotencyKey: mutation, body: { asset_id: unit.id }, unitPreview: unit,
      });
      if (!outcome) {
        submitting.current = false;
        setSaving(false);
        return;
      }
      if (outcome.state === 'rejected') {
        haptics.error();
        // Keep the rejected changes in one place. Never queue the same
        // photo again from a form that no longer owns its file.
        router.replace({ pathname: '/sync/attention', params: { change: mutation } });
      } else {
        if (outcome.state === 'applied') toast('Unit added to the job');
        dismiss();
      }
    } catch (e) {
      submitting.current = false;
      setSaving(false);
      setError(describeError(e));
    }
  }

  function save() {
    if (checking || match || !site || !make.trim() || !model.trim()) return;
    const before: NonNullable<Submission['before']> = [];
    const siteId = site.kind === 'existing' ? site.id : uuidv7();
    if (site.kind === 'new') {
      before.push({ id: uuidv7(), method: 'POST', path: '/v1/sites', body: { id: siteId, name: site.name, address: site.address } });
    }
    const unit = {
      id: uuidv7(), manufacturer_text: make.trim(), model_text: model.trim(),
      serial: serial.trim() || null, refrigerant: refrigerant.trim() || null, voltage: voltage.trim() || null,
    };
    before.push({
      id: uuidv7(), method: 'POST', path: '/v1/assets',
      body: {
        ...unit, site_id: siteId, equipment_model_id: matched?.id ?? null,
        nameplate_photo_key: photoKey ?? photo?.localRef ?? null,
      },
      attachments: photo && !photoKey ? [photo] : [],
    });
    void assign({
      ...unit, site_id: siteId, site_name: site.name, site_address: site.address,
      site_version: site.kind === 'existing' ? site.version : undefined,
    }, before);
  }

  const missing = !make.trim() ? 'manufacturer' : !model.trim() ? 'model' : null;
  const chooseSite = !missing && !site;
  const action = checking ? (
    <Button label="Checking serial number" loading size="large" block onPress={save} />
  ) : match ? (
    <Button label="Review matching unit" size="large" block onPress={() => { Keyboard.dismiss(); setReviewedMatch(match); }} />
  ) : missing ? (
    <Button label={missing === 'manufacturer' ? 'Enter manufacturer' : 'Enter model'} icon="keyboard-outline"
      size="large" block onPress={() => (missing === 'manufacturer' ? makeInput : modelInput).current?.focus()} />
  ) : chooseSite ? (
    <SitePicker primary value={null} onChange={setSite} />
  ) : (
    <Button label={photo ? 'Confirm equipment' : 'Save equipment'} size="large" block loading={saving} onPress={save} testID="save-unit" />
  );
  return (
    <View style={styles.reviewRoot}>
      <View style={[styles.reviewHeader, { paddingTop: insets.top + space.xs }]}>
        <IconButton icon="arrow-left" label="Close" disabled={saving} onPress={dismiss} />
        <Text variant="headline" align="center" style={styles.flex} numberOfLines={1}>{existing ? 'Equipment' : photo ? 'Nameplate' : (site?.name ?? 'Equipment')}</Text>
        <View style={styles.spacer48} />
      </View>
      <Screen
        key={existing ? 'match' : 'form'}
        topInset={false}
        scrollLabel={existing ? 'Matching unit details' : undefined}
        footer={existing
          ? <Button label="Use this unit" icon="check" size="large" block loading={saving} onPress={() => void assign(existing)} testID="use-existing" />
          : action}
        secondaryAction={existing
          ? <Button label="It is a different unit" variant="ghost" block disabled={saving} onPress={() => setReviewedMatch(null)} />
          : <Button label={photo ? 'Retake photo' : 'Scan nameplate'} variant="quiet" block onPress={retake} disabled={saving} />}
      >
        <Text variant="display" accessibilityRole="header">{existing ? 'Is this the unit?' : photo ? 'Check the scan' : 'Enter unit details'}</Text>
        {!existing && matched ? <Tag label="Model matched" tone="verified" icon="check" /> : null}
        {!existing && photo ? <NameplatePhoto uri={photo.previewUri} /> : null}

        {typed && result && Object.values(typed).some(value => value.trim()) ? (
          <Banner tone="info">Your entries are unchanged. Check the details against the label.</Banner>
        ) : null}
        {note ? <Banner tone="unverified">{note}</Banner> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}

        {existing ? (
          <MatchingUnit unit={existing} saved={reviewedMatch.saved} site={site} model={model} photo={photo?.previewUri}
            checkLabel={!!flag('manufacturer', make) || !!flag('serial', serial)} />
        ) : (
          <>
            <TextField ref={makeInput} label="Manufacturer" returnKeyType="next" onSubmitEditing={() => modelInput.current?.focus()} value={make} onChangeText={setMake} flag={flag('manufacturer', make)} maxLength={100} autoCapitalize="words" testID="make" />
            <TextField ref={modelInput} label="Model" value={model} onChangeText={setModel} flag={flag('model', model)} maxLength={100} autoCapitalize="characters" autoCorrect={false} testID="model" />
            <TextField label="Serial number" value={serial} onChangeText={setSerial} flag={flag('serial', serial)} maxLength={100} autoCapitalize="characters" autoCorrect={false} testID="serial" />
            {match ? <Text variant="callout" tone="secondary">
              {match.saved ? 'These details match a unit saved on this phone. Check its site before continuing.' : 'This manufacturer and serial number are on file. Review the unit or correct the details.'}
            </Text> : null}
            <View style={stacked ? styles.stacked : styles.pair}>
              <View style={!stacked && styles.flex}>
                <TextField label="Refrigerant" value={refrigerant} onChangeText={setRefrigerant} flag={flag('refrigerant', refrigerant)} maxLength={20} autoCapitalize="characters" autoCorrect={false} placeholder="R-410A" />
              </View>
              <View style={!stacked && styles.flex}>
                <TextField label="Power supply" value={voltage} onChangeText={setVoltage} flag={flag('voltage', voltage)} maxLength={40} autoCorrect={false} placeholder="208-230/1/60" />
              </View>
            </View>
            {result ? (
              matched ? (
                <Banner tone="verified" icon="book-open-variant">{`Matches ${matched.manufacturer} ${matched.family} in the library`}</Banner>
              ) : (
                <Banner tone="unverified" icon="book-off-outline">
                  {result.equipment_model ? "Details changed. We’ll check the model when you save." : "No library match found"}
                </Banner>
              )
            ) : null}
            {!chooseSite && <>
              <SectionHeader title="Site" />
              <SitePicker value={site} onChange={setSite} />
            </>}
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
  pair: { flexDirection: 'row', gap: space.md },
  stacked: { gap: space.lg },
  flex: { flex: 1 },
});
