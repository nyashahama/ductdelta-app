import { z } from 'zod';

import type { MessageDraft } from './drafts';

const id = z.string().uuid();
const date = z.string().datetime({ offset: true });
const recipient = z.object({ id, name: z.string(), role: z.enum(['lead', 'admin']) });
const request = z.object({
  id, recipient_id: id, requested_by: id, session_id: id, job_id: id,
  requester_name: z.string(), recipient_name: z.string(), recipient_active: z.boolean(),
  reference: z.string(), site: z.string(), equipment: z.string(), serial: z.string(),
  question: z.string().min(1), reply: z.string().min(1).optional(),
  status: z.enum(['sent', 'acknowledged', 'answered', 'cancelled', 'ended']),
  requested_at: date, acknowledged_at: date.optional(), answered_at: date.optional(), cancelled_at: date.optional(),
}).refine(r => (r.status === 'answered' ? !!r.reply && !!r.answered_at : !r.reply && !r.answered_at)
  && (r.status === 'cancelled') === !!r.cancelled_at && (r.status !== 'acknowledged' || !!r.acknowledged_at));
export type LeadRequest = z.infer<typeof request>;
export type Recipient = z.infer<typeof recipient>;

export const pending = (r: LeadRequest) => r.status === 'sent' || r.status === 'acknowledged';
export const matchesDraft = (d: MessageDraft, r: LeadRequest) =>
  r.id === d.id && r.question === d.text.trim() && r.recipient_id === d.recipient;

const byOwner = (user: string, session: string) =>
  request.refine(r => r.requested_by === user && r.session_id === session);
export const visitHelp = (user: string, session: string) => z.object({
  active: z.boolean(), recipients: z.array(recipient.refine(p => p.id !== user)),
  requests: z.array(byOwner(user, session)),
});

// The read copy has no directory, unit details or live request state.
const answer = z.object({
  id, session_id: id, requested_by: id, job_id: id,
  recipient_name: z.string(), question: z.string().min(1),
  reply: z.string().min(1), answered_at: date,
});
export const confirmedAnswers = (user: string, session: string) =>
  z.array(answer.refine(r => r.requested_by === user && r.session_id === session));
export const questionReceipt = (user: string, session: string, draft: MessageDraft) =>
  byOwner(user, session).refine(r => matchesDraft(draft, r));
export const cancelReceipt = (user: string, session: string, question: string) =>
  byOwner(user, session).refine(r => r.id === question && r.status === 'cancelled');

export const inbox = (user: string) => z.object({
  items: z.array(request.refine(r => r.recipient_id === user && pending(r))), more: z.boolean(),
});
export const assignedQuestion = (user: string, question: string) =>
  request.refine(r => r.recipient_id === user && r.id === question);
export const replyReceipt = (r: LeadRequest, reply?: string) =>
  assignedQuestion(r.recipient_id, r.id).refine(next => next.session_id === r.session_id
    && next.requested_by === r.requested_by && next.job_id === r.job_id
    && (reply === undefined ? !!next.acknowledged_at : next.reply === reply.trim()));
