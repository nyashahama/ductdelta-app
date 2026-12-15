import { useLayoutEffect, useRef } from 'react';

import type { Quantity, Unit } from '@/api/schemas';

import { adjustReading } from './units';

/** Several presses can arrive before the dial repaints. Accumulate every
 * change, but only accept Record or Save for a value already on screen. */
export function useReadingDial(shown: Quantity | null, change: (text: string, unit: Unit) => void) {
  const latest = useRef(shown);
  useLayoutEffect(() => { latest.current = shown; }, [shown]);

  function adjust(delta: -1 | 1) {
    const current = latest.current;
    if (!current) return;
    const text = adjustReading(current, delta);
    if (text === null) return;
    latest.current = { value: Number(text), unit: current.unit };
    change(text, current.unit);
  }

  function submit(save: (quantity: Quantity) => void) {
    if (shown && latest.current === shown) save(shown);
  }

  return { adjust, submit };
}
