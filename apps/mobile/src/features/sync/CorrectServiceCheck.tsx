import { useRef, useState, type ReactNode } from 'react';

import { describeError } from '@/api/errors';
import { ServiceCheckFields } from '@/features/fix/ServiceCheckFields';
import { checkVerification, emptyFix, fixLimits, type FixForm } from '@/features/fix/fixForm';
import { useRepairEntry } from '@/features/fix/useRepairEntry';
import { repairText, syncText } from '@/messages';
import { correctedNotes, type RefusedCheck, type ServiceCorrection } from '@/offline/repairCheck';
import { Button, Sheet, Text } from '@/ui';

type Props = {
  site?: string;
  check: RefusedCheck;
  reviewed: string;
  online: boolean;
  save: (change: ServiceCorrection) => Promise<boolean>;
  children: ReactNode;
};

function problem(check: RefusedCheck, form: FixForm) {
  if (correctedNotes(check, form.verification ?? '').length > fixLimits.notes) return syncText.shortCheck;
  return checkVerification(form, false);
}

export function CorrectServiceCheck(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Button label={syncText.correctCheck} icon="pencil-outline" block onPress={() => setOpen(true)} />
    {open && <Editor {...props} close={() => setOpen(false)} />}
  </>;
}

function Editor({ site, check, reviewed, online, save, children, close }: Props & { close: () => void }) {
  const { draft: { form }, read, changeForm } = useRepairEntry(() => ({ form: emptyFix(null), after: null }));
  const [error, setError] = useState('');
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const invalid = problem(check, form);

  async function submit() {
    const { form: current } = read();
    if (sending.current || !current.service_result || !current.verification || problem(check, current)) return;
    sending.current = true;
    setBusy(true);
    try {
      if (await save({ reviewed, result: current.service_result, verification: current.verification })) close();
      else setError(syncText.checkChanged);
    } catch (e) {
      setError(describeError(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet visible expanded title={syncText.correctCheck} subtitle={syncText.replaceCheck}
      onClose={() => { if (!sending.current) close(); }}
      footer={<>
        {error ? <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">{error}</Text> : null}
        <Button label={online ? repairText.closeSaveReport : repairText.saveOffline} block loading={busy}
          disabled={!form.service_result || !!invalid} onPress={() => void submit()} />
      </>}>
      {site && <Text variant="bodyStrong">{site}</Text>}
      <ServiceCheckFields form={form} busy={busy} onChange={changeForm}
        errors={{ verification: form.verification ? invalid : undefined }} />
      {children}
    </Sheet>
  );
}
