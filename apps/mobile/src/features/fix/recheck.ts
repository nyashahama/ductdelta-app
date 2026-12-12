import type { Quantity } from '@/api/schemas';
import { checkReading, parseReading, readingInputText, unitLabel } from '@/features/session/units';

// The existing service-note field travels with the repair through the outbox,
// copy, edit and export. Match the exact step and original value on reopen.
function prefix(seq: number, before: Quantity) {
  return `Repair check (step ${seq}): ${readingInputText(before.value)} ${unitLabel(before.unit)} before, `;
}

export function encodeRecheck(notes: string, seq: number, before: Quantity, after: number, original?: string | null) {
  const line = original && readRecheck(original, seq, before) === after
    ? original.split('\n', 1)[0]
    : prefix(seq, before) + readingInputText(after) + ' ' + unitLabel(before.unit) + ' after.';
  return [line, notes.trim()].filter(Boolean).join('\n');
}

export function readRecheck(notes: string | undefined | null, seq: number, before: Quantity): number | null {
  const line = notes?.split('\n', 1)[0];
  const start = prefix(seq, before);
  const end = ' ' + unitLabel(before.unit) + ' after.';
  if (!line?.startsWith(start) || !line.endsWith(end)) return null;
  const input = line.slice(start.length, -end.length);
  const value = parseReading(input);
  if (value === null || checkReading(input, before.unit).kind === 'impossible') return null;
  return value;
}

// Only take the first line out of the text field if the reading can be
// presented and edited separately with its original step and unit.
export function splitRecheck(notes: string | null | undefined, seq: number, before: Quantity) {
  const after = readRecheck(notes, seq, before);
  const text = notes ?? '';
  return { after, notes: after === null ? text : text.split('\n').slice(1).join('\n') };
}
