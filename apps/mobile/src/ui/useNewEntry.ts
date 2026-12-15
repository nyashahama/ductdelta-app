import { useLayoutEffect, useRef } from 'react';
import type { ViewInstance } from 'react-native';

export type Reveal = (target: ViewInstance | null) => void;

/** Reveal the new row or its first warning, leaving ordinary edits in place. */
export function useNewEntry(count: number, reveal: Reveal, warning = false) {
  const last = useRef<ViewInstance>(null);
  const previous = useRef({ count, warning });
  useLayoutEffect(() => {
    if (count > previous.current.count || (warning && !previous.current.warning)) reveal(last.current);
    previous.current = { count, warning };
  }, [count, reveal, warning]);
  return last;
}
