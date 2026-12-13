import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';

import type { Asset } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { DraftContents } from '@/features/fix/RepairDraft';
import type { FixForm } from '@/features/fix/fixForm';
import { readRepairDraft } from '@/features/fix/repairDraftStore';
import { fixFromRecord } from '@/features/fix/fixRecord';
import { useAsset, type useJob } from '@/features/jobs/queries';
import { commonText, syncText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { fileExists, previewUri } from '@/offline/files';
import { useOnline } from '@/offline/network';
import { parseBody, UnitPreviewSchema } from '@/offline/outbox';
import type { UnitReview } from '@/offline/replaceUnit';
import type { SiteChoice } from '@/offline/siteDrafts';
import { Banner, Button, Loading, Sheet, space, Text } from '@/ui';

import { sameUnit } from './identification';
import { MatchingUnit } from './MatchingUnit';
import { NameplateDetail, NameplatePhoto } from './NameplatePhoto';

type Props = {
  review: UnitReview;
  site: SiteChoice | null;
  refreshJob: ReturnType<typeof useJob>['refetch'];
  busy: boolean;
  onConfirm: (asset: Asset, draft?: FixForm) => void;
  onClose: () => void;
};

type Check = 'checking' | 'unavailable' | 'changed' | { unit: Asset; draft?: FixForm };

/** The conflict identifies a candidate. Use live copies of both records
 * for confirmation. Never turn a saved directory hit into a replacement. */
export function UnitConflictReview(props: Props) {
  const online = useOnline();
  const { outbox } = useData();
  const { create, entered } = props.review;
  const [photo, setPhoto] = useState<string | null>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!entered.nameplate_photo_key) return;
    let active = true;
    void outbox.refusedLabel(create.resource_id, create.id).then(file => {
      if (active) setPhoto(file && fileExists(file) ? previewUri(file) : null);
    }).catch(() => { if (active) setPhoto(null); });
    return () => { active = false; };
  }, [outbox, create.resource_id, create.id, entered.nameplate_photo_key]);

  const close = () => setExpanded(false);
  const detail = expanded && photo ? {
    content: <NameplateDetail uri={photo} close={close} onError={() => { setPhoto(null); close(); }} />,
    onClose: close,
  } : undefined;
  const opening = entered.nameplate_photo_key && photo === undefined;
  const label = photo ? <NameplatePhoto uri={photo} onEnlarge={() => setExpanded(true)} />
    : photo === null ? <Banner tone="unverified">{syncText.noLabelPhoto}</Banner> : null;

  return (
    <Sheet visible expanded title={syncText.matchingUnit} onClose={props.onClose} detail={detail}>
      {opening ? <Loading label={syncText.openingLabel} /> : online ? <CheckSelection {...props} label={label} hasPhoto={!!photo} /> : <>
        <Banner tone="offline">{syncText.reconnectUnit}</Banner>
        {label}
      </>}
      <Button label={syncText.keepForReview} block variant="quiet" disabled={props.busy} onPress={props.onClose} />
    </Sheet>
  );
}

// The technician can choose another site while identifying equipment.
// Older phones only saved the site on the job.
function selectedSite({ link, entered }: UnitReview, fallback: SiteChoice | null): SiteChoice | null {
  if (!link.unit_preview_json) return fallback;
  const preview = UnitPreviewSchema.safeParse(parseBody({ body_json: link.unit_preview_json }));
  if (!preview.success) return fallback;
  const unit = preview.data;
  if (unit.id !== entered.id || unit.site_id !== entered.site_id || !unit.site_name?.trim() ||
      unit.model_text !== entered.model_text || !sameUnit(unit, entered.manufacturer_text, entered.serial)) return fallback;
  return { kind: 'existing', id: unit.site_id, name: unit.site_name, address: unit.site_address };
}

// Disconnecting unmounts this check. Reconnection must verify both records
// again before the confirmation action can return.
function CheckSelection({ review, site, refreshJob, busy, onConfirm, label, hasPhoto }: Props & { label: React.ReactNode; hasPhoto: boolean }) {
  const { user } = useSignedIn();
  const { store } = useData();
  const { refetch: refreshUnit } = useAsset(review.existing.id);
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<Check>('checking');
  const { manufacturer_text: make, serial, model_text: model } = review.entered;
  const unitId = review.existing.id;
  const typedId = review.entered.id;
  const submitted = !!review.fix;
  const { resource_id: jobId, if_match: version } = review.link;

  useEffect(() => {
    let active = true;
    const options = { cancelRefetch: false };
    const pending = readRepairDraft(store, user.id, {
      kind: 'job', id: jobId, assetId: typedId, proposal: null, evidence: null, fixCount: 0,
    });
    void Promise.all([refreshJob(options), refreshUnit(options), pending]).then(([jobResult, unitResult, pending]) => {
      if (!active) return;
      const { data: job } = jobResult;
      const { data: unit } = unitResult;
      if (jobResult.isError || unitResult.isError || !job || !unit || job._offline || unit._offline) {
        setCheck('unavailable');
      } else if (job.id !== jobId || job.assigned_to !== user.id || job.asset_id || job.asset ||
          version !== `"${job.version}"` || unit.id !== unitId || !sameUnit(unit, make, serial) ||
          (pending && (submitted || pending.status !== 'ready' || pending.after !== null))) {
        setCheck('changed');
      } else {
        setCheck({ unit, draft: pending?.form });
      }
    }).catch(() => { if (active) setCheck('unavailable'); });
    return () => { active = false; };
  }, [attempt, jobId, make, refreshJob, refreshUnit, serial, store, submitted, typedId, unitId, user.id, version]);

  const queuedForm = useMemo(() => review.fix ? {
    ...fixFromRecord(review.fix, null), symptom: review.fix.symptom ?? '',
  } : null, [review.fix]);
  if (check === 'checking') return <Loading label={syncText.checkingUnit} />;
  if (typeof check === 'string') {
    return <>
      <Banner tone="unverified">{check === 'changed' ? syncText.reviewChanged : syncText.checkUnitFailed}</Banner>
      <Button label={commonText.tryAgain} block onPress={() => {
        setCheck('checking');
        setAttempt(count => count + 1);
      }} />
    </>;
  }
  const form = check.draft ?? queuedForm;
  return (
    <View style={{ gap: space.lg }}>
      <MatchingUnit unit={check.unit} saved={false} site={selectedSite(review, site)} model={model} checkLabel={false} />
      {label}
      {form && <>
        <Text variant="headline">{syncText.heldReport}</Text>
        <DraftContents form={form} />
        <Text variant="callout">{syncText.returnDraft}</Text>
      </>}
      <Text variant="callout" tone="secondary">
        {hasPhoto ? syncText.replaceWithPhoto : syncText.replaceSetup}
      </Text>
      <Button label={form ? syncText.linkAndKeep : syncText.useUnit} block size="large"
        onPress={() => onConfirm(check.unit, check.draft)} loading={busy} testID="confirm-matching-unit" />
    </View>
  );
}
