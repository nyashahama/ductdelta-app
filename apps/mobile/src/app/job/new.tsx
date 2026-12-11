import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { useSubmit } from '@/features/jobs/useSubmit';
import { Banner, Button, Chip, color, Icon, Screen, space, Text, TextField } from '@/ui';

const quickFaults = ['Not cooling', 'No heat', 'Not running', 'Tripping the breaker', 'Short cycling', 'Noisy', 'Leaking water', 'Fault code showing'];

export default function NewJob() {
  const submit = useSubmit();
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    const id = uuidv7();
    const reported = fault.trim();
    try {
      const outcome = await submit(
        { id, resourceId: id, method: 'POST', path: '/v1/jobs', body: reported ? { id, reported_fault: reported } : { id } },
        'Job saved on this phone. It will send when you are back online.',
      );
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        return;
      }
      router.replace({ pathname: '/job/[id]', params: { id } });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen topInset={false} footer={<Button label="Create job" size="large" block icon="check" loading={busy} onPress={create} testID="create-job" />}>
      <View style={styles.intro}>
        <Text variant="title2">What did the customer report?</Text>
        <Text variant="callout" tone="secondary">
          A few words is enough. You can identify the unit on the next screen.
        </Text>
      </View>
      <View style={styles.chips}>
        {quickFaults.map((label) => (
          <Chip key={label} label={label} tone="neutral" selected={fault === label} onPress={() => setFault((current) => (current === label ? '' : label))} />
        ))}
      </View>
      <TextField
        label="Reported fault"
        testID="reported-fault"
        value={fault}
        onChangeText={setFault}
        placeholder="e.g. Rooftop unit runs but blows warm air"
        multiline
        maxLength={2000}
        hint="Optional"
      />
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <View style={styles.next}>
        <Icon name="camera-outline" size={22} tint={color.action.primary} />
        <Text variant="callout" tone="secondary" style={styles.nextText}>
          Next, photograph the nameplate. DuctDelta reads the make, model and serial for you.
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  intro: { gap: space.xs, paddingTop: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  next: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start', backgroundColor: color.info.bg, borderRadius: 14, padding: space.lg },
  nextText: { flex: 1 },
});
