import type { SessionEvent } from '@/api/schemas';

import { visitEvidence } from './visitEvidence';

function item(seq: number, kind: SessionEvent['kind'], data: Record<string, unknown>): SessionEvent {
  return { id: String(seq), seq, kind, payload: { v: 1, ...data }, actor: 'tech', created_at: '2026-11-12T12:00:00Z' };
}

it('lists extra observations newest first, including notes saved on the phone', () => {
  const note = item(4.5, 'note', { text: 'Key at reception' });
  const events = [
    item(1, 'symptom', { text: 'Too warm', photo_keys: ['private/one', 'private/two'] }),
    item(2, 'photo', { key: 'private/image', caption: 'Before the repair' }),
    item(4, 'feedback', { reason: 'inaccurate_citation', note: 'Wrong diagram' }),
    { ...item(3, 'note', { text: 'Gate closed' }), client_created_at: '2026-11-12T10:00:00Z' },
    note,
  ];
  const result = visitEvidence(events, { status: 'active', steps: [] });
  expect(result).toMatchObject([
    { detail: 'Key at reception', pending: true },
    { title: 'Source does not say that', detail: 'Wrong diagram' },
    { detail: 'Gate closed', at: '2026-11-12T10:00:00Z', pending: false },
    { id: '2', title: 'Visit photo', photo: { kind: 'visit', count: 1 }, detail: 'Before the repair' },
    { id: '1', title: '2 fault photos', photo: { kind: 'fault', count: 2 } },
  ]);
  expect(JSON.stringify(result)).not.toContain('private/');
  expect(events[2]?.seq).toBe(4);
});

it('shows a spoken note once and keeps answers in their diagnostic steps', () => {
  const result = visitEvidence([
    item(1, 'audio', { key: 'private/audio' }),
    item(2, 'transcript', { audio_seq: 1, text: 'Frost visible' }),
    item(3, 'audio', { for_card_seq: 2, key: 'private/answer' }),
    item(4, 'transcript', { audio_seq: 3, text: 'It runs' }),
    item(5, 'photo', { for_card_seq: 4, key: 'private/inspection' }),
    item(6, 'note', { text: {} }),
    item(7, 'skip', { reason: 'no_access', note: 'Locked' }),
    item(8, 'conclusion_rejected', { reason: 'Already replaced' }),
    item(9, 'abandoned', { reason: 'escalated', note: 'Lead on the way' }),
  ], { status: 'abandoned', steps: [{ response: { kind: 'voice', seq: 4, text: 'It runs' } }] });
  expect(result.map(entry => entry.detail)).toEqual(['Lead on the way', 'Already replaced', 'Locked', 'Frost visible']);
  expect(result[0]?.title).toBe('Escalated to someone else');
});

it('accounts for each recording when speech fails or a typed answer arrives first', () => {
  const events = [
    item(1, 'audio', { key: 'private/voice' }),
    item(2, 'audio', { for_card_seq: 1, key: 'private/answer' }),
  ];
  expect(visitEvidence(events, { status: 'active', steps: [] })).toMatchObject([
    { title: 'Voice answer', detail: 'No transcript yet.' },
    { title: 'Voice note', detail: 'No transcript yet.' },
  ]);
  const closed = visitEvidence([...events, item(4, 'transcript', { audio_seq: 2, text: 'Coil is clear' })],
    { status: 'closed', steps: [{ response: { kind: 'answer', seq: 3, text: 'Clear' } }] });
  expect(closed).toMatchObject([
    { title: 'Voice answer', detail: 'Coil is clear' },
    { title: 'Voice note', detail: 'Transcript unavailable.' },
  ]);
  expect(JSON.stringify(closed)).not.toContain('private/');
});
