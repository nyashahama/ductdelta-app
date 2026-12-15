import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import { Platform, type ViewInstance } from 'react-native';

export type Reveal = (target: ViewInstance | null) => void;

// Android dispatches scroll commands before mounting the taller form.
// Wait for the new scroll range and cancel if the entry goes away.
export function afterFormLayout(show: () => void) {
  if (Platform.OS !== 'android') {
    show();
    return;
  }
  const frame = requestAnimationFrame(show);
  return () => cancelAnimationFrame(frame);
}

/** Reveal the new row or its first warning, leaving ordinary edits in place. */
export function useNewEntry(count: number, reveal: Reveal, warning = false) {
  const last = useRef<ViewInstance>(null);
  const previous = useRef({ count, warning });
  const show = useEffectEvent(() => reveal(last.current));
  useLayoutEffect(() => {
    const added = count > previous.current.count || (warning && !previous.current.warning);
    previous.current = { count, warning };
    if (added) return afterFormLayout(() => show());
  }, [count, warning]);
  return last;
}
