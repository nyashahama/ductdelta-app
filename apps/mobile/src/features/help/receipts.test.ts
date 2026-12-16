import { assignedQuestion, inbox, matchesDraft, questionReceipt, replyReceipt, visitHelp } from './receipts';

const id = '0190a6e4-0000-7000-8000-000000000001';
const session = '0190a6e4-0000-7000-8000-000000000002';
const lead = '0190a6e4-0000-7000-8000-000000000003';
const tech = '0190a6e4-0000-7000-8000-000000000004';
const draft = { id, text: '  Which family? ', recipient: lead };
const sent = {
  id, session_id: session, job_id: '0190a6e4-0000-7000-8000-000000000005',
  recipient_id: lead, recipient_name: 'Morgan', recipient_active: true,
  requested_by: tech, requester_name: 'Alex', question: 'Which family?',
  requested_at: '2026-12-15T10:19:00Z', status: 'sent' as const,
  reference: 'OPS-42', site: 'School', equipment: 'AR-48', serial: '7345',
};
const answered = { ...sent, status: 'answered' as const, reply: 'Please send the model.',
  answered_at: '2026-12-15T10:21:00Z' };

it('confirms the exact draft and owner even if a reply arrived before the receipt', () => {
  const schema = questionReceipt(tech, session, draft);
  expect(schema.safeParse(sent).success).toBe(true);
  expect(schema.safeParse(answered).success).toBe(true);
  for (const change of [{ question: 'Different' }, { recipient_id: tech }, { requested_by: lead },
    { id: lead }, { session_id: lead }]) {
    expect(schema.safeParse({ ...sent, ...change }).success).toBe(false);
  }
  expect(matchesDraft({ ...draft, text: 'Newer edit' }, sent)).toBe(false);
});

it('refuses cross-visit histories, cross-lead inbox results and incomplete replies', () => {
  const view = { active: true, recipients: [], requests: [sent, answered] };
  expect(visitHelp(tech, session).safeParse(view).success).toBe(true);
  expect(visitHelp(tech, lead).safeParse(view).success).toBe(false);
  expect(visitHelp(lead, session).safeParse(view).success).toBe(false);
  expect(inbox(lead).safeParse({ items: [sent], more: false }).success).toBe(true);
  expect(inbox(tech).safeParse({ items: [sent], more: false }).success).toBe(false);
  expect(inbox(lead).safeParse({ items: [answered], more: false }).success).toBe(false);
  expect(assignedQuestion(lead, id).safeParse({ ...answered, reply: undefined }).success).toBe(false);
  expect(assignedQuestion(lead, session).safeParse(sent).success).toBe(false);
  const receipt = replyReceipt(sent, 'Please send the model.');
  expect(receipt.safeParse(answered).success).toBe(true);
  for (const row of [sent, { ...answered, session_id: id }, { ...answered, reply: 'Old answer' }]) {
    expect(receipt.safeParse(row).success).toBe(false);
  }
});
