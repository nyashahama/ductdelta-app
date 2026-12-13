import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';

import type { JobDetail } from '@/api/schemas';
import { useSignedIn } from '@/auth/session';
import { RecordUnavailable, StorageUnavailable } from '@/features/RecordUnavailable';
import { commonText, draftText, repairText } from '@/messages';
import { useData } from '@/offline/DataProvider';
import { Banner, Button, Loading, Screen, Text } from '@/ui';
import { equipmentName } from '@/ui/format';

import { DraftContents } from './RepairDraft';
import { ReportUnit } from './ReportUnit';
import { moveEarlierRepair } from './earlierRepairStore';
import type { FixForm } from './fixForm';
import { jobRepairContext, readRepairDraft, readRepairIndex } from './repairDraftStore';
import { sessionDraftRoute } from './repairIndex';

/** Only opened after the active visit passes useVisitScreen. Never start a
 * blank report from a stale link or overwrite work already in this diagnosis. */
export function EarlierRepair({ job, jobId, visitId }: { job: JobDetail; jobId: string; visitId: string }) {
  const { user } = useSignedIn();
  const { store } = useData();
  const queries = useQueryClient();
  const permitted = (!job.asset || job.asset.id === job.asset_id) && job.id === jobId && job.assigned_to === user.id &&
    job.session?.id === visitId && job.session.job_id === jobId;
  const context = jobRepairContext(job, job.asset_id ?? null);
  const { assetId } = context;
  const saved = useQuery({
    queryKey: ['earlier-repair', user.id, jobId, visitId, assetId, context.fixCount],
    enabled: permitted, networkMode: 'always', gcTime: 0, retry: false,
    queryFn: async () => ({
      prior: await readRepairDraft(store, user.id, context),
      current: sessionDraftRoute(await readRepairIndex(store, user.id), visitId),
    }),
  });
  const move = useMutation({
    networkMode: 'always', gcTime: 0, retry: false,
    mutationFn: async (form: FixForm) => !!assetId && moveEarlierRepair(store, user, jobId, visitId, assetId, form),
  });

  function resume(form: FixForm) {
    if (move.isPending) return;
    move.mutate(form, {
      onSuccess(moved) {
        if (!moved) {
          void saved.refetch();
          return;
        }
        queries.removeQueries({ queryKey: ['repair-draft', user.id, { kind: 'session', id: visitId }], type: 'inactive' });
        void queries.invalidateQueries({ queryKey: ['repair-index', user.id] });
        void queries.invalidateQueries({ queryKey: ['drafts', user.id] });
        router.replace({ pathname: '/session/[id]/close', params: { id: visitId, manual: '1' } });
      },
    });
  }

  if (permitted && saved.isPending) return <Loading label={repairText.openingPrior} />;
  if (permitted && saved.isError) return <StorageUnavailable retry={() => void saved.refetch()} />;
  if (!permitted || !saved.data?.prior) {
    return <RecordUnavailable title={repairText.priorUnavailable} jobId={job.id}
      message={repairText.checkVisit} />;
  }
  const { prior, current } = saved.data;
  const changed = !assetId || prior.status !== 'ready';
  return (
    <>
      <Stack.Screen options={{ title: draftText.earlierRepair }} />
      <Screen topInset={false} footer={
        current && !changed ? <Button label={repairText.openCurrent} block size="large" onPress={() => router.replace(current)} />
          : changed ? <Button label={commonText.viewJob} block size="large" onPress={() => router.dismissTo({ pathname: '/job/[id]', params: { id: jobId } })} />
            : <Button label={repairText.usePrior} block size="large" loading={move.isPending}
              disabled={saved.isFetching} onPress={() => resume(prior.form)} />
      }>
        <Text variant="title2" accessibilityRole="header">{changed ? repairText.priorNotes : job.asset?.site_name || commonText.repairReport}</Text>
        {!changed && <ReportUnit name={equipmentName(job.asset)} serial={job.asset?.serial} order={job.external_ref} />}
        {prior.status === 'reopened' ? <Banner tone="unverified" title={repairText.reopened}>
          {repairText.olderVisit}
        </Banner> : changed ? <Banner tone="unverified" title={repairText.changedUnit}>
          {repairText.olderUnit}
        </Banner> : current ? <Banner tone="info" title={repairText.haveReport}>
          {repairText.keepBoth}
        </Banner> : <Text tone="secondary">
          {repairText.startedBefore}
        </Text>}
        {move.isError && <Banner tone="danger">{repairText.moveFailed}</Banner>}
        {move.data === false && !current && !changed &&
          <Banner tone="unverified">{repairText.changed}</Banner>}
        <DraftContents form={prior.form} />
      </Screen>
    </>
  );
}
