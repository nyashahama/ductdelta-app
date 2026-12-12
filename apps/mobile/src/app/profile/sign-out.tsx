import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';

import { describeError } from '@/api/errors';
import { useSession, useSignedIn } from '@/auth/session';
import { backToProfile, DetailIntro } from '@/features/me/ProfileDetails';
import { useData } from '@/offline/DataProvider';
import { useOutboxRows } from '@/offline/useOutbox';
import { Button, ListRow, Loading, Screen, space, useToast } from '@/ui';
import { TopBar } from '@/ui/TopBar';

export default function SignOut() {
  const { user } = useSignedIn();
  const { signOut } = useSession();
  const { rows, loaded, failed } = useOutboxRows();
  const { cache } = useData();
  const drafts = useQuery({ queryKey: ['draft-count', user.id], queryFn: () => cache.draftCount(), gcTime: 0, staleTime: 0 });
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const unsent = rows.length;
  const refused = rows.filter(row => row.status === 'needs_attention').length;
  const hasWork = unsent > 0 || !!drafts.data || drafts.isError || failed;
  const firstName = user.name.trim().split(/\s+/)[0];

  async function leave() {
    if (leaving) return;
    setLeaving(true);
    try {
      await signOut();
    } catch (error) {
      toast(describeError(error), 'warning');
      setLeaving(false);
    }
  }

  if (drafts.isPending || (!loaded && !failed)) return <Loading label="Checking for unsent work" />;

  return (
    <>
      <TopBar title="Sign out" onBack={backToProfile} />
      <Screen
        topInset={false}
        contentStyle={{ paddingHorizontal: space.xxl }}
        footer={hasWork ? (
          <>
            <Button label="Stay signed in" size="large" disabled={leaving} block onPress={backToProfile} />
            <Button label="Delete and sign out" variant="danger" size="large" block loading={leaving} onPress={() => void leave()} testID="confirm-sign-out" />
          </>
        ) : (
          <>
            <Button label="Sign out" variant="danger" size="large" block loading={leaving} onPress={() => void leave()} testID="confirm-sign-out" />
            <Button label="Stay signed in" variant="quiet" size="large" disabled={leaving} block onPress={backToProfile} />
          </>
        )}
      >
        {hasWork ? (
          <>
            <DetailIntro
              icon="alert-outline"
              tone="danger"
              title={drafts.isError || failed ? 'Couldn’t check for unsent work' : 'Delete unsent work?'}
              message="Signing out deletes your drafts and unsent changes from this phone, including attached photos and recordings. Stay signed in to keep them."
            />
            {!!drafts.data && <ListRow icon="pencil-outline" title={`${drafts.data} unsent ${drafts.data === 1 ? 'draft' : 'drafts'}`} subtitle="Return to Day to finish your work" onPress={() => router.dismissTo('/')} />}
            {unsent > 0 && <ListRow icon="cloud-upload-outline" title="Review unsent work" subtitle={`${unsent - refused} waiting · ${refused} need attention`} onPress={() => router.push('/sync')} />}
          </>
        ) : (
          <DetailIntro icon="shield-check-outline" title={firstName ? `Sign out, ${firstName}?` : 'Sign out?'} message="Your changes are synced. Saved pages and job details will be cleared from this phone." />
        )}
      </Screen>
    </>
  );
}
