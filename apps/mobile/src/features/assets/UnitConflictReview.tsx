import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';

import type { Asset } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { DraftContents } from '@/features/fix/RepairDraft';
import { fixFromRecord } from '@/features/fix/fixRecord';
import { useAsset, type useJob } from '@/features/jobs/queries';
import { commonText, syncText } from '@/messages';
import { useOnline } from '@/offline/network';
import type { UnitReview } from '@/offline/replaceUnit';
import type { SiteChoice } from '@/offline/siteDrafts';
import { Banner, Button, Loading, Sheet, space, Text } from '@/ui';

import { sameUnit } from './identification';
import { MatchingUnit } from './MatchingUnit';

type Props = {
  review: UnitReview;
  site: SiteChoice | null;
  refreshJob: ReturnType<typeof useJob>['refetch'];
  busy: boolean;
  onConfirm: (asset: Asset) => void;
  onClose: () => void;
};

type Check = 'checking' | 'unavailable' | 'changed' | Asset;

/** The conflict identifies a candidate. Use live copies of both records
 * for confirmation. Never turn a saved directory hit into a replacement. */
export function UnitConflictReview({ review, site, refreshJob, busy, onConfirm, onClose }: Props) {
  const { user } = useSignedIn();
  const online = useOnline();
  const { refetch: refreshUnit } = useAsset(online ? review.existing.id : null);
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<Check>('checking');
  const { manufacturer_text: make, serial, model_text: model } = review.entered;
  const unitId = review.existing.id;
  const { resource_id: jobId, if_match: version } = review.link;

  useEffect(() => {
    setCheck('checking');
    if (!online) return;
    let active = true;
    const options = { cancelRefetch: false };
    void Promise.all([refreshJob(options), refreshUnit(options)]).then(([jobResult, unitResult]) => {
      if (!active) return;
      const { data: job } = jobResult;
      const { data: unit } = unitResult;
      if (jobResult.isError || unitResult.isError || !job || !unit || job._offline || unit._offline) {
        setCheck('unavailable');
      } else if (job.id !== jobId || job.assigned_to !== user.id || job.asset_id || job.asset ||
          version !== `"${job.version}"` || unit.id !== unitId || !sameUnit(unit, make, serial)) {
        setCheck('changed');
      } else {
        setCheck(unit);
      }
    }).catch(() => { if (active) setCheck('unavailable'); });
    return () => { active = false; };
  }, [attempt, jobId, make, online, refreshJob, refreshUnit, serial, unitId, user.id, version]);

  const form = useMemo(() => review.fix ? {
    ...fixFromRecord(review.fix, null), symptom: review.fix.symptom ?? '',
  } : null, [review.fix]);
  return (
    <Sheet visible expanded title={syncText.matchingUnit} onClose={onClose}>
      {!online ? <Banner tone="offline">{syncText.reconnectUnit}</Banner>
        : check === 'checking' ? <Loading label={syncText.checkingUnit} />
        : typeof check === 'string' ? <>
          <Banner tone="unverified">{check === 'changed' ? syncText.reviewChanged : syncText.checkUnitFailed}</Banner>
          <Button label={commonText.tryAgain} block onPress={() => setAttempt(count => count + 1)} />
        </> : (
          <View style={{ gap: space.lg }}>
            <MatchingUnit unit={check} saved={false} site={site} model={model} checkLabel={false} />
            {form && <>
              <Text variant="headline">{syncText.heldReport}</Text>
              <DraftContents form={form} />
              <Text variant="callout">{syncText.returnDraft}</Text>
            </>}
            <Text variant="callout" tone="secondary">
              {review.entered.nameplate_photo_key ? syncText.replaceWithPhoto : syncText.replaceSetup}
            </Text>
            <Button label={form ? syncText.linkAndKeep : syncText.useUnit} block size="large"
              onPress={() => onConfirm(check)} loading={busy} testID="confirm-matching-unit" />
          </View>
        )}
      <Button label={syncText.keepForReview} block variant="quiet" disabled={busy} onPress={onClose} />
    </Sheet>
  );
}
