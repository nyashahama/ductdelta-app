import { router } from 'expo-router';
import { useState } from 'react';

import { describeError } from '@/api/errors';
import { useSession, useSignedIn } from '@/auth/session';
import { backToProfile, DetailIntro } from '@/features/me/ProfileDetails';
import { useSyncState } from '@/offline/DataProvider';
import { Button, ListRow, Screen, space, useToast } from '@/ui';
import { TopBar } from '@/ui/TopBar';

export default function SignOut() {
  const { user } = useSignedIn();
  const { signOut } = useSession();
  const sync = useSyncState();
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const unsent = sync.pending + sync.needsAttention;
  const firstName = user.name.trim().split(/\s+/)[0];

  async function leave() {
    setLeaving(true);
    try {
      await signOut();
    } catch (error) {
      toast(describeError(error));
      setLeaving(false);
    }
  }

  return (
    <>
      <TopBar title="Sign out" onBack={backToProfile} />
      <Screen
        topInset={false}
        contentStyle={{ paddingHorizontal: space.xxl }}
        footer={unsent ? (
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
        {unsent ? (
          <>
            <DetailIntro
              icon="alert-outline"
              tone="danger"
              title={`${unsent} ${unsent === 1 ? 'change hasn’t' : 'changes haven’t'} sent`}
              message="Signing out deletes these changes from this phone, including attached photos and recordings. Stay signed in to keep them."
            />
            <ListRow icon="cloud-upload-outline" title="Review unsent work" subtitle={`${sync.pending} waiting · ${sync.needsAttention} need attention`} onPress={() => router.push('/sync')} />
          </>
        ) : (
          <DetailIntro icon="shield-check-outline" title={firstName ? `Sign out, ${firstName}?` : 'Sign out?'} message="Your changes are synced. Saved pages and job details will be cleared from this phone." />
        )}
      </Screen>
    </>
  );
}
