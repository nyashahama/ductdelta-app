import { useQueryClient } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { SitePicker, type SiteChoice } from '@/features/assets/SitePicker';
import { useSubmit } from '@/features/jobs/useSubmit';
import { useOnline } from '@/offline/network';
import { Banner, Button, color, Divider, Icon, ListRow, PressableScale, Screen, space, Text, TextField, type IconName } from '@/ui';

const faultLimit = 2000;
const quickFaults: [string, IconName][] = [['Not cooling', 'thermometer'], ['Poor airflow', 'pulse'], ['Unusual noise', 'waveform']];

export default function NewJob() {
  const submit = useSubmit();
  const focused = useIsFocused();
  const creating = useRef(false);
  useEffect(() => () => { creating.current = false; }, [focused]);
  const queries = useQueryClient();
  const online = useOnline();
  const [site, setSite] = useState<SiteChoice | null>(null);
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reports = fault ? fault.split('\n') : [];

  function toggleReport(label: string) {
    const next = [...reports];
    const selected = next.indexOf(label);
    if (selected < 0) next.push(label);
    else next.splice(selected, 1);
    const issue = next.join('\n');
    if (issue.length > faultLimit) {
      setError('Shorten the issue to fit 2,000 characters before adding a report.');
      return;
    }
    setFault(issue);
    setError(null);
  }

  async function create() {
    if (!focused || creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    const id = uuidv7();
    const reported = fault.trim();
    try {
      const outcome = await submit(
        { id, resourceId: id, method: 'POST', path: '/v1/jobs', siteDraft: site, body: reported ? { id, reported_fault: reported } : { id } },
        'Job saved on this phone. Waiting to send.',
        'local',
      );
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        return;
      }
      if (site) void queries.invalidateQueries({ queryKey: ['site-drafts'] });
      if (!creating.current) return;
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
      {!online ? <Banner tone="offline">Save the job here. It will send when you reconnect.</Banner> : null}
      <Text variant="display" accessibilityRole="header">{online ? 'What’s happening?' : 'Reported issue'}</Text>
      <View style={styles.site}>
        <Text variant="subhead" tone="secondary">Site · optional</Text>
        <SitePicker value={site} onChange={setSite} onClear={() => setSite(null)} disabled={busy} />
        {site && <Text variant="footnote" tone="secondary">Saved on this phone with the job until you link equipment.</Text>}
      </View>
      <TextField
        label="Reported issue"
        testID="reported-fault"
        value={fault}
        onChangeText={text => { setFault(text); setError(null); }}
        editable={!busy}
        placeholder="Describe what the customer reported"
        multiline
        maxLength={faultLimit}
        style={styles.fault}
      />
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <View>
        <Text variant="subhead" tone="secondary">Common reports</Text>
        {quickFaults.map(([label, icon]) => {
          const checked = reports.includes(label);
          return (
            <View key={label}>
              <PressableScale accessibilityRole="checkbox" aria-checked={checked} accessibilityLabel={label}
                disabled={busy} onPress={() => toggleReport(label)}>
                <ListRow title={label} icon={icon}
                  trailing={<Icon name={checked ? 'check' : 'plus'} tint={checked ? color.action.primary : color.text.muted} size={22} />} />
              </PressableScale>
              <Divider />
            </View>
          );
        })}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  site: { gap: space.sm },
  fault: { minHeight: 86, backgroundColor: color.bg.surface, borderColor: color.border.subtle },
});
