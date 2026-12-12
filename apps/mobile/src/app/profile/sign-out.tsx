import { router } from 'expo-router';
import { useState } from 'react';

import { describeError } from '@/api/errors';
import { useSession, useSignedIn } from '@/auth/session';
import { backToProfile, DetailIntro } from '@/features/me/ProfileDetails';
import { useDraftCount } from '@/features/me/draftCount';
import { useOutboxRows } from '@/offline/useOutbox';
import { Button, ListRow, Loading, Screen, space, useToast } from '@/ui';
import { TopBar } from '@/ui/TopBar';

function warningTitle(drafts: number, changes: number) {
  const counts = [
    drafts ? `${drafts} ${drafts === 1 ? 'draft' : 'drafts'}` : null,
    changes ? `${changes} unsent ${changes === 1 ? 'change' : 'changes'}` : null,
  ];
  return `Delete ${counts.filter(Boolean).join(' and ')}?`;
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
      <TopBar title="Sign out" onBack={backToProfile} />
      <Screen
        topInset={false}
        contentStyle={{ paddingHorizontal: space.xxl }}
        footer={
          <>
            <Button label="Stay signed in" variant={hasWork || checking ? 'primary' : 'quiet'} size="large" disabled={leaving} block onPress={backToProfile} />
            <Button label={hasWork ? 'Delete and sign out' : 'Sign out'} variant="danger" size="large" block loading={leaving} disabled={checking}
              onPress={() => void leave()} testID="confirm-sign-out" />
          </>
        }
      >
        {checking && !hasWork ? (
          <Loading label="Checking for unsent work" />
        ) : hasWork ? (
          <>
            <DetailIntro
              icon="alert-outline"
              tone="danger"
              title={unchecked ? 'Couldn’t check for unsent work' : warningTitle(drafts.data ?? 0, unsent)}
              message="Signing out deletes unsent work from this phone, including photos and recordings. Stay signed in to keep it."
            />
            {unchecked && <Button label="Try again" variant="secondary" disabled={leaving} onPress={() => {
              if (failed) retry();
              if (drafts.isError) void drafts.refetch();
            }} />}
            {!drafts.isError && !!drafts.data && <ListRow icon="pencil-outline" title={`${drafts.data} unsent ${drafts.data === 1 ? 'draft' : 'drafts'}`} subtitle="Review drafts and stay signed in" onPress={() => router.replace('/profile/drafts')} />}
            {!failed && unsent > 0 && <ListRow icon="cloud-upload-outline" title="Review unsent work" subtitle={`${unsent - refused} waiting · ${refused} ${refused === 1 ? 'needs' : 'need'} attention`} onPress={() => router.push('/sync')} />}
          </>
        ) : (
          <DetailIntro icon="shield-check-outline" title={firstName ? `Sign out, ${firstName}?` : 'Sign out?'} message="Your changes are synced. Saved pages and job details will be cleared from this phone." />
        )}
      </Screen>
    </>
  );
}
