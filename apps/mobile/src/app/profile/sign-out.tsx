import { router } from 'expo-router';
import { useState } from 'react';

import { describeError } from '@/api/errors';
import { useSession, useSignedIn } from '@/auth/session';
import { backToProfile, DetailIntro } from '@/features/me/ProfileDetails';
import { useDraftCount } from '@/features/me/draftCount';
import { commonText, draftText, profileText, syncText } from '@/messages';
import { useOutboxRows } from '@/offline/useOutbox';
import { Button, ListRow, Loading, Screen, space, useToast } from '@/ui';
import { TopBar } from '@/ui/TopBar';

function warningTitle(drafts: number, changes: number) {
  const counts: string[] = [];
  if (drafts) counts.push(draftText.count(drafts));
  if (changes) counts.push(syncText.unsentCount(changes));
  return profileText.deleteWork(counts);
}

export default function SignOut() {
  const { user } = useSignedIn();
  const { signOut } = useSession();
  const { rows, loaded, failed, retry } = useOutboxRows();
  const drafts = useDraftCount('sign-out');
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const unsent = rows.length;
  const refused = rows.filter(row => row.status === 'needs_attention').length;
  const unchecked = drafts.isError || failed;
  const checking = drafts.isPending || drafts.isFetching || (!loaded && !failed);
  const hasWork = unsent > 0 || !!drafts.data || unchecked;
  const firstName = user.name.trim().split(/\s+/)[0];

  async function leave() {
    if (leaving || checking) return;
    setLeaving(true);
    try {
      await signOut();
    } catch (error) {
      toast(describeError(error), 'warning');
      setLeaving(false);
    }
  }

  return (
    <>
      <TopBar title={profileText.signOut} onBack={backToProfile} />
      <Screen
        topInset={false}
        contentStyle={{ paddingHorizontal: space.xxl }}
        footer={
          <>
            <Button label={profileText.staySignedIn} variant={hasWork || checking ? 'primary' : 'quiet'} size="large" disabled={leaving} block onPress={backToProfile} />
            <Button label={hasWork ? profileText.deleteAndSignOut : profileText.signOut} variant="danger" size="large" block loading={leaving} disabled={checking}
              onPress={() => void leave()} testID="confirm-sign-out" />
          </>
        }
      >
        {checking && !hasWork ? (
          <Loading label={profileText.checkUnsent} />
        ) : hasWork ? (
          <>
            <DetailIntro
              icon="alert-outline"
              tone="danger"
              title={unchecked ? profileText.cantCheckUnsent : warningTitle(drafts.data ?? 0, unsent)}
              message={profileText.unsentWarning}
            />
            {unchecked && <Button label={commonText.tryAgain} variant="secondary" disabled={leaving} onPress={() => {
              if (failed) retry();
              if (drafts.isError) void drafts.refetch();
            }} />}
            {!drafts.isError && !!drafts.data && (
              <ListRow icon="pencil-outline" title={profileText.unsentDrafts(drafts.data)}
                subtitle={profileText.reviewDrafts} onPress={() => router.replace('/profile/drafts')} />
            )}
            {!failed && unsent > 0 && (
              <ListRow icon="cloud-upload-outline" title={profileText.reviewUnsent}
                subtitle={syncText.waitingSummary(unsent - refused, refused)} onPress={() => router.replace('/sync')} />
            )}
          </>
        ) : (
          <DetailIntro icon="shield-check-outline" title={firstName ? profileText.signOutName(firstName) : profileText.confirmSignOut}
            message={profileText.clearSynced} />
        )}
      </Screen>
    </>
  );
}
