import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { SitePicker, type SiteChoice } from '@/features/assets/SitePicker';
import { useSubmit } from '@/features/jobs/useSubmit';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, Divider, ListRow, Screen, space, Text, TextField, type IconName } from '@/ui';

const quickFaults: [string, IconName][] = [['Not cooling', 'thermometer'], ['Poor airflow', 'pulse'], ['Unusual noise', 'waveform']];

export default function NewJob() {
  const submit = useSubmit();
  const creating = useRef(false);
  const queries = useQueryClient();
  const online = useOnline();
  const [site, setSite] = useState<SiteChoice | null>(null);
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    const id = uuidv7();
    const reported = fault.trim();
    try {
      const outcome = await submit(
        { id, resourceId: id, method: 'POST', path: '/v1/jobs', siteDraft: site, body: reported ? { id, reported_fault: reported } : { id } },
        'Job saved on this phone. Waiting to send.',
      );
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        return;
      }
      if (site) await queries.invalidateQueries({ queryKey: ['site-drafts'] });
      router.replace({ pathname: '/job/[id]', params: { id } });
    } catch (e) {
      setError(describeError(e));
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  return (
    <Screen topInset={false} footer={
      <Button label={online ? 'Create job' : 'Save on this phone'} size="large" block loading={busy} onPress={create} testID="create-job" />
    }>
      {!online ? <Banner tone="offline">New work is saved on this phone.</Banner> : null}
      <Text variant="display" accessibilityRole="header">{online ? 'What’s happening?' : 'Reported issue'}</Text>
      <View style={styles.site}>
        <Text variant="subhead" tone="secondary">Site · optional</Text>
        <SitePicker value={site} onChange={setSite} />
        {site && <Text variant="footnote" tone="secondary">Saved on this phone with the job until you link equipment.</Text>}
      </View>
      <TextField
        label="Reported issue"
        testID="reported-fault"
        value={fault}
        onChangeText={setFault}
        placeholder="Describe what the customer reported"
        multiline
        maxLength={2000}
        style={styles.fault}
      />
      {online ? (
        <View>
          <Text variant="subhead" tone="secondary">Common reports</Text>
          {quickFaults.map(([label, icon]) => (
            <View key={label}>
              <ListRow title={label} icon={icon} onPress={() => setFault((current) => current === label ? '' : label)} />
              <Divider />
            </View>
          ))}
        </View>
      ) : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  site: { gap: space.sm },
  fault: { minHeight: 86, backgroundColor: color.bg.surface, borderColor: color.border.subtle },
});
