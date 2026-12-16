import { useRef, useState } from 'react';

import type { FixForm } from './fixForm';
import type { RepairDraft } from './repairDraftStore';

export type FormChange = Partial<FixForm> | ((current: FixForm) => Partial<FixForm> | null);

/** Native input, a keypad result and Save can arrive before a render.
 * Apply each change synchronously and persist it once, outside React's
 * render and state updaters. Save and Copy use the same latest values. */
export function useRepairEntry(initial: () => RepairDraft, persist?: (next: RepairDraft) => void) {
  const [draft, setDraft] = useState(initial);
  const latest = useRef(draft);

  function change(next: RepairDraft) {
    latest.current = next;
    setDraft(next);
    persist?.(next);
  }

  function changeForm(edit: FormChange) {
    const { form, after } = latest.current;
    const patch = typeof edit === 'function' ? edit(form) : edit;
    if (patch) change({ form: { ...form, ...patch }, after });
  }

  function changeAfter(after: number | null) {
    const current = latest.current;
    change({ form: after === current.after ? current.form : { ...current.form, service_result: undefined }, after });
  }

  return { draft, read: () => latest.current, changeForm, changeAfter };
}
