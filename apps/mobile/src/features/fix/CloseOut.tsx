import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ReduceMotion, ZoomIn } from 'react-native-reanimated';

import { describeError } from '@/api/errors';
import { uuidv7 } from '@/api/ids';
import { FixRecordSchema, type FixRecordInput } from '@/api/schemas';
import type { MutationOutcome } from '@/offline/sync';
import { Banner, Button, color, haptics, Icon, radius, Screen, space, Text, useToast } from '@/ui';

import { FixRecordForm } from './FixRecordForm';
import { fsmPreview, toFixInput, validateFix, type FixErrors, type FixForm } from './fixForm';

type Done = { kind: 'applied'; recordId: string; summary: string } | { kind: 'queued'; summary: string };

type Props = {
  initial: FixForm;
  symptom: 'required' | 'optional' | 'hidden';
  symptomHint?: string;
  unitName: string | null;
  intro?: ReactNode;
  submitLabel: string;
  accepted: boolean;
  onSubmit: (input: FixRecordInput) => Promise<MutationOutcome>;
};

/** Writing the fix record, then the summary to paste into the FSM. */
export function CloseOut({ initial, symptom, symptomHint, unitName, intro, submitLabel, accepted, onSubmit }: Props) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<FixErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  async function submit() {
    const found = validateFix(form, { symptomRequired: symptom === 'required' });
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setError('Fill in the highlighted fields.');
      haptics.error();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const outcome = await onSubmit(toFixInput(form, { id: uuidv7(), accepted }));
      if (outcome.state === 'rejected') {
        setError(outcome.message);
        haptics.error();
        return;
      }
      const record = outcome.state === 'applied' ? FixRecordSchema.safeParse(outcome.body) : null;
      haptics.success();
      setDone(record?.success ? { kind: 'applied', recordId: record.data.id, summary: record.data.fsm_summary } : { kind: 'queued', summary: fsmPreview(form, unitName) });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return <FixDone done={done} unitName={unitName} />;
  }

  return (
    <Screen topInset={false} footer={<Button label={submitLabel} icon="check" size="large" block loading={busy} onPress={submit} testID="submit-fix" />}>
      {intro}
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <FixRecordForm form={form} onChange={setForm} errors={errors} symptom={symptom} symptomHint={symptomHint} />
    </Screen>
  );
}

export function FixDone({ done, unitName }: { done: Done; unitName: string | null }) {
  const toast = useToast();
  async function copy() {
    await Clipboard.setStringAsync(done.summary);
    haptics.success();
    toast('Copied. Paste it into the job notes.');
  }
  return (
    <Screen
      topInset={false}
      footer={
        <View style={styles.footer}>
          <Button label="Copy for FSM" icon="content-copy" size="large" block onPress={() => void copy()} testID="copy-fsm" />
          <Button label="Back to jobs" variant="ghost" size="large" block onPress={() => router.dismissAll()} testID="back-to-jobs" />
        </View>
      }
    >
      <View style={styles.hero} testID="fix-done">
        <Animated.View entering={ZoomIn.springify().damping(12).reduceMotion(ReduceMotion.System)} style={[styles.badge, done.kind === 'queued' && styles.badgeQueued]}>
          <Icon name={done.kind === 'applied' ? 'check-bold' : 'cloud-check-outline'} size={44} tint={color.text.inverse} />
        </Animated.View>
        <Animated.View entering={FadeInDown.delay(120).duration(300).reduceMotion(ReduceMotion.System)} style={styles.heroText}>
          <Text variant="display" align="center">
            {done.kind === 'applied' ? 'Job closed' : 'Saved on this phone'}
          </Text>
          <Text variant="body" tone="secondary" align="center">
            {done.kind === 'applied'
              ? `The fix is on record${unitName ? ` for the ${unitName}` : ''}. It helps the next technician on this model.`
              : 'The fix record sends when you are back online. You can copy the summary now.'}
          </Text>
        </Animated.View>
      </View>
      <Animated.View entering={FadeInDown.delay(220).duration(300).reduceMotion(ReduceMotion.System)} style={styles.summary}>
        <Text variant="kicker" tone="secondary">
          For your FSM job notes
        </Text>
        <Text variant="callout" selectable testID="fsm-summary">
          {done.summary}
        </Text>
      </Animated.View>
      {done.kind === 'applied' ? (
        <Button label="View fix record" variant="quiet" icon="file-document-outline" onPress={() => router.replace({ pathname: '/fix/[id]', params: { id: done.recordId } })} />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  footer: { gap: space.sm, flex: 1 },
  hero: { alignItems: 'center', gap: space.lg, paddingTop: space.xxl },
  badge: { width: 96, height: 96, borderRadius: 48, backgroundColor: color.verified.text, alignItems: 'center', justifyContent: 'center' },
  badgeQueued: { backgroundColor: color.offline.bg },
  heroText: { gap: space.sm },
  summary: { gap: space.sm, backgroundColor: color.bg.surface, borderRadius: radius.card, padding: space.lg },
});
