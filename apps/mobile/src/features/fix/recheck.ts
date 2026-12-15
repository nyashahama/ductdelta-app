import type { Quantity, StoredStepCard } from '@/api/schemas';
import { checkReading, parseReading, readingInputText, unitLabel } from '@/features/session/units';

type Check = Pick<StoredStepCard, 'seq' | 'step_number'>;

// The existing service-note field travels with the repair through the outbox,
// copy, edit and export. Match the exact step and original value on reopen.
function prefix(card: Check, before: Quantity, legacy = false) {
  // Older reports called the source event sequence a step number.
  const step = legacy ? card.seq : `${card.step_number}, ref ${card.seq}`;
  return `Repair check (step ${step}): ${readingInputText(before.value)} ${unitLabel(before.unit)} before, `;
}

export function encodeRecheck(notes: string, card: Check, before: Quantity, after: number, original?: string | null) {
  const line = original && readRecheck(original, card, before) === after
    ? original.split('\n', 1)[0]
    : prefix(card, before) + readingInputText(after) + ' ' + unitLabel(before.unit) + ' after.';
  return [line, notes.trim()].filter(Boolean).join('\n');
}

export function readRecheck(notes: string | undefined | null, card: Check, before: Quantity): number | null {
  const line = notes?.split('\n', 1)[0];
  const start = [prefix(card, before), prefix(card, before, true)].find(text => line?.startsWith(text));
  const end = ' ' + unitLabel(before.unit) + ' after.';
  if (!start || !line?.endsWith(end)) return null;
  const input = line.slice(start.length, -end.length);
  const value = parseReading(input);
  if (value === null || checkReading(input, before.unit).kind === 'impossible') return null;
  return value;
}

// Only take the first line out of the text field if the reading can be
// presented and edited separately with its original step and unit.
export function splitRecheck(notes: string | null | undefined, card: Check, before: Quantity) {
  const after = readRecheck(notes, card, before);
  const text = notes ?? '';
  return { after, notes: after === null ? text : text.split('\n').slice(1).join('\n') };
}
