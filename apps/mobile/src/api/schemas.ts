/**
 * Runtime schemas for the API responses the app reads, written from
 * design/openapi.yaml. contract.test.ts checks the enumerations and required
 * fields here against that file so the two cannot drift silently.
 */
import { z } from 'zod';

export const units = ['VAC', 'VDC', 'A', 'ohm', 'uF', 'psig', 'kPa', 'inWC', 'Pa', 'degF', 'degC', 'RPM', 'percent', 'Hz'] as const;
export const stepKinds = ['test', 'inspect', 'ask', 'conclude'] as const;
export const sessionStatuses = ['active', 'concluded', 'closed', 'abandoned'] as const;
export const jobStatuses = ['open', 'in_progress', 'closed', 'cancelled'] as const;
export const outcomes = ['pending', 'held', 'callback', 'unknown'] as const;
export const positions = ['card', 'pending', 'concluded', 'closed', 'unavailable'] as const;
export const progressStages = [
  'waiting',
  'looking_up_fault_code',
  'searching_manual',
  'reading_pages',
  'checking_prior_fixes',
  'checking_asset_history',
  'writing',
] as const;
export const streamErrorCodes = ['brain_unavailable', 'budget_exceeded', 'invalid_card', 'internal'] as const;
export const pageKinds = ['fault_table', 'wiring', 'parts', 'procedure', 'spec', 'other'] as const;
export const equipmentKinds = ['rooftop', 'split', 'chiller', 'refrigeration', 'other'] as const;
export const roles = ['tech', 'lead', 'admin'] as const;
export const skipReasons = ['unsafe', 'no_access', 'no_tool', 'not_applicable', 'other'] as const;
export const feedbackReasons = ['wrong_unit_type', 'already_checked', 'unsafe_suggestion', 'inaccurate_citation', 'other'] as const;
export const abandonReasons = ['fixed_without_app', 'wrong_asset', 'escalated', 'other'] as const;
export const eventKinds = [
  'symptom',
  'photo',
  'audio',
  'transcript',
  'reading',
  'answer',
  'skip',
  'correction',
  'feedback',
  'note',
  'step_card',
  'superseded_card',
  'conclusion_accepted',
  'conclusion_rejected',
  'error',
  'abandoned',
  'resumed',
] as const;

export type Unit = (typeof units)[number];
export type StepKind = (typeof stepKinds)[number];
export type SessionStatus = (typeof sessionStatuses)[number];
export type JobStatus = (typeof jobStatuses)[number];
export type Outcome = (typeof outcomes)[number];
export type Position = (typeof positions)[number];
export type ProgressStage = (typeof progressStages)[number];
export type SkipReason = (typeof skipReasons)[number];
export type FeedbackReason = (typeof feedbackReasons)[number];
export type AbandonReason = (typeof abandonReasons)[number];
export type EventKind = (typeof eventKinds)[number];

const id = z.string();
const timestamp = z.string();

export const UserSchema = z.object({
  id,
  email: z.string(),
  name: z.string(),
  role: z.enum(roles),
  active: z.boolean(),
  version: z.number(),
});

export const TenantSchema = z.object({
  id,
  name: z.string(),
  time_zone: z.string(),
  unit_system: z.enum(['imperial', 'metric']),
});

export const VerifyResponseSchema = z.object({
  token: z.string(),
  device_proof: z.string().optional(),
  expires_at: timestamp.optional(),
  user: UserSchema,
  tenant: TenantSchema,
});

export const MeSchema = z.object({
  user: UserSchema, tenant: TenantSchema,
  expires_at: z.iso.datetime({ offset: true }).optional(),
});

export const AuthSessionSchema = z.object({
  id,
  kind: z.enum(['bearer', 'cookie']),
  user_agent: z.string().nullish(),
  created_at: timestamp,
  last_seen_at: timestamp,
  current: z.boolean(),
});

// The search field accepts a 100-character make, a space and a 100-character model.
export const equipmentSearchLimit = 201;

export const EquipmentModelSchema = z.object({
  id,
  manufacturer: z.string(),
  family: z.string(),
  kind: z.enum(equipmentKinds).catch('other'),
});

export const SiteSchema = z.object({
  id,
  name: z.string(),
  address: z.string().nullish(),
  version: z.number(),
});

export const AssetSchema = z.object({
  id,
  site_id: id,
  equipment_model_id: id.nullish(),
  manufacturer_text: z.string(),
  model_text: z.string(),
  serial: z.string().nullish(),
  refrigerant: z.string().nullish(),
  voltage: z.string().nullish(),
  installed_on: z.string().nullish(),
  nameplate_photo_key: z.string().nullish(),
  equipment_model: EquipmentModelSchema.nullish(),
  site_name: z.string().optional(),
  site_address: z.string().nullish(),
  site_version: z.number().int().positive().optional(),
  has_manuals: z.boolean(),
  version: z.number(),
});

const decisionSource = z.enum(['labeller', 'lead']).nullish().catch(null);

export const AssetHistoryItemSchema = z.object({
  job_id: id,
  // Older saved histories have summaries only. Don't infer permission from a job ID.
  can_open_job: z.boolean().optional(),
  job_version: z.number().int().positive().optional(),
  fix_record_id: id.nullish(),
  session_id: id.nullish(),
  opened_at: timestamp,
  status: z.enum(jobStatuses),
  reported_fault: z.string().nullish(),
  root_cause: z.string().nullish(),
  outcome: z.enum(outcomes).nullish().catch(null),
  outcome_source: decisionSource,
});

export const AssetDetailSchema = AssetSchema.extend({
  history: z.array(AssetHistoryItemSchema).default([]),
});

export const SessionSchema = z.object({
  id,
  job_id: id,
  status: z.enum(sessionStatuses),
  step_count: z.number().optional(),
  created_at: timestamp,
});

export const JobSchema = z.object({
  id,
  asset_id: id.nullish(),
  assigned_to: id.nullish(),
  reported_fault: z.string().nullish(),
  status: z.enum(jobStatuses),
  external_ref: z.string().nullish(),
  opened_at: timestamp,
  closed_at: timestamp.nullish(),
  version: z.number(),
});

export const EndedDiagnosisSchema = z.object({
  id: id.min(1),
  job_id: id,
  safety_reported: z.boolean().optional(),
  ended_at: z.iso.datetime({ offset: true }),
  reason: z.enum([...abandonReasons, 'idle_timeout', '']).catch(''),
});

type LogLinks = { session?: z.infer<typeof SessionSchema> | null; ended_diagnoses?: z.infer<typeof EndedDiagnosisSchema>[] };

function logsMatch(jobId: string, { session, ended_diagnoses: logs }: LogLinks) {
  return !logs || (new Set(logs.map(log => log.id)).size === logs.length &&
    logs.every(log => log.job_id === jobId && (log.id !== session?.id || session.status === 'abandoned')));
}

const JobAssigneeSchema = z.object({ id, name: z.string(), active: z.boolean() });

export const JobDetailSchema = JobSchema.extend({
  assignee: JobAssigneeSchema.optional(),
  asset: AssetSchema.nullish(),
  session: SessionSchema.nullish(),
  ended_diagnoses: z.array(EndedDiagnosisSchema).optional(),
  fix_record_id: id.nullish(),
  fix_record_ids: z.array(id).optional(),
}).refine(job => !job.assignee || job.assignee.id === job.assigned_to, 'The technician does not match this job.')
  .refine(job => logsMatch(job.id, job), 'The visit logs do not match this job.');

/** Servers predating include=details return only the list fields. */
export const WorkdayJobSchema = JobSchema.extend({
  details: z.object({
    assignee: JobAssigneeSchema.optional(),
    asset: AssetSchema.nullable(),
    session: SessionSchema.nullable(),
    ended_diagnoses: z.array(EndedDiagnosisSchema).optional(),
    fix_record_id: id.nullable(),
    fix_record_ids: z.array(id),
  }).optional(),
}).refine(({ id, asset_id, assigned_to, details }) => !details || (
  (!details.assignee || details.assignee.id === assigned_to) &&
  details.asset?.id === (asset_id ?? undefined) &&
  (!details.session || details.session.job_id === id) && logsMatch(id, details) &&
  details.fix_record_id === (details.fix_record_ids[0] ?? null)
), 'The visit details do not match this job.').transform(({ details, ...job }) => ({ ...job, ...details }));

export const QuantitySchema = z.object({ value: z.number(), unit: z.enum(units) });

export const CitationSchema = z.object({
  source: z.enum(['page', 'fix_record']),
  id,
  claim: z.string(),
  verified: z.boolean().optional(),
  label: z.string().optional(),
});

export const HypothesisSchema = z.object({ cause: z.string(), likelihood: z.number() });

export const ConclusionSchema = z.object({
  cause: z.string(),
  confidence: z.number(),
  action: z.string(),
  parts: z.array(z.object({ part_number: z.string(), description: z.string() })).optional(),
});

export const StepCardSchema = z.object({
  kind: z.enum(stepKinds),
  title: z.string(),
  instruction: z.string(),
  expected: z.object({ value: z.number(), unit: z.enum(units), tolerance: z.number().optional() }).nullish(),
  choices: z.array(z.string()).optional(),
  safety: z.array(z.string()),
  citations: z.array(CitationSchema),
  hypotheses: z.array(HypothesisSchema),
  conclusion: ConclusionSchema.nullish(),
});

export const StoredStepCardSchema = StepCardSchema.extend({
  seq: z.number(),
  step_number: z.number(),
  for_seq: z.number(),
  unverified_claims: z.boolean(),
  evidence_reviewed: z.boolean().optional(),
  safety_added_by_server: z.boolean(),
  escalation: z.boolean().optional(),
  technician_stopped: z.boolean().optional(),
});

export const SessionEventSchema = z.object({
  id,
  seq: z.number(),
  actor: z.enum(['tech', 'brain', 'system']),
  actor_user_id: id.nullish(),
  kind: z.enum(eventKinds),
  payload: z.looseObject({ v: z.number() }),
  client_created_at: timestamp.nullish(),
  created_at: timestamp,
});

const SessionLogSchema = SessionSchema.extend({
  equipment_at_start: AssetSchema.pick({ id: true, manufacturer_text: true, model_text: true, serial: true }).optional(),
});

export const AbandonReceiptSchema = SessionLogSchema.extend({
  // Earlier servers returned only the session header.
  event: SessionEventSchema.extend({
    kind: z.literal('abandoned'),
    actor: z.literal('tech'),
    payload: z.looseObject({ v: z.number(), reason: z.enum(abandonReasons), note: z.string().optional() }),
    seq: z.number().int().min(2),
  }).optional(),
}).transform(({ event, equipment_at_start, ...session }) => ({
  session, event, equipment: equipment_at_start, card: undefined,
}));

export const SessionWithEventsSchema = SessionLogSchema.extend({
  events: z.array(SessionEventSchema),
});

export const SessionPositionSchema = z.object({
  transcript_status: z.literal('unavailable').optional(),
  session: SessionSchema,
  event: SessionEventSchema.optional(),
  position: z.enum(positions),
  card: StoredStepCardSchema.optional(),
});

export const StreamProgressSchema = z.object({
  stage: z.enum(progressStages).catch('waiting'),
  detail: z.string().optional(),
});
export const StreamSupersededSchema = z.object({ for_seq: z.number() });
export const StreamErrorSchema = z.object({
  code: z.enum(streamErrorCodes).catch('internal'),
  message: z.string(),
  retryable: z.boolean(),
});

export const PartUsedSchema = z.object({
  part_number: z.string(),
  description: z.string().nullish(),
  quantity: z.number(),
});

export const RefrigerantEntrySchema = z.object({
  refrigerant: z.string(),
  recovered_lb: z.number(),
  charged_lb: z.number(),
});

export const RepairConflictSchema = z.object({
  job_id: id.min(1),
  asset_id: id.min(1),
  status: z.enum(['closed', 'in_progress']),
  confirmed_at: z.iso.datetime({ offset: true }),
  root_cause: z.string().min(1),
  action: z.string().min(1),
});

export const ServiceResultSchema = z.enum(['restored', 'unverified']);
export const FixRecordSchema = z.object({
  current_for_job: z.boolean().optional(),
  service_result: ServiceResultSchema.optional(),
  id,
  job_id: id,
  session_id: id.nullish(),
  asset_id: id,
  symptom: z.string(),
  fault_codes: z.array(z.string()).optional(),
  root_cause: z.string(),
  action: z.string(),
  fsm_summary: z.string(),
  notes: z.string().nullish(),
  accepted_brain_conclusion: z.boolean().optional(),
  parts_used: z.array(PartUsedSchema),
  refrigerant: z.array(RefrigerantEntrySchema),
  confirmed_by: id,
  confirmed_at: timestamp,
  editable_until: timestamp,
  reviewed_at: timestamp.nullish(),
  team_note: z.string().optional(),
  outcome_source: decisionSource,
  outcome: z.enum(outcomes).catch('unknown'),
  version: z.number(),
});

export const FixRecordDraftSchema = z.object({
  root_cause: z.string(),
  action: z.string(),
  fault_codes: z.array(z.string()).optional(),
  parts_used: z.array(PartUsedSchema).optional(),
});

export const NameplateFieldSchema = z.object({ value: z.string().nullable(), confidence: z.number() });

export const AssetIdentificationSchema = z.object({
  fields: z.object({
    manufacturer: NameplateFieldSchema,
    model: NameplateFieldSchema,
    serial: NameplateFieldSchema,
    refrigerant: NameplateFieldSchema,
    voltage: NameplateFieldSchema,
  }),
  needs_confirmation: z.boolean(),
  equipment_model: EquipmentModelSchema.nullish(),
  existing_asset: AssetSchema.nullish(),
});

export const UploadSlotSchema = z.object({
  key: z.string(),
  put_url: z.string(),
  required_headers: z.record(z.string(), z.string()),
  expires_at: timestamp,
});

export const FaultCodeSchema = z.object({
  id,
  document_id: id,
  document_title: z.string(),
  page_id: id,
  page_number: z.number(),
  code: z.string(),
  meaning: z.string(),
  probable_causes: z.array(z.string()),
});

export const PartSchema = z.object({
  id,
  document_id: id,
  document_title: z.string(),
  page_id: id,
  page_number: z.number(),
  part_number: z.string(),
  description: z.string(),
});

export const PageHitSchema = z.object({
  page_id: id,
  document_id: id,
  document_title: z.string(),
  number: z.number(),
  kind: z.enum(pageKinds).catch('other'),
  snippet: z.string(),
  score: z.number(),
});

export const LibrarySearchSchema = z.object({
  equipment_model_id: id.optional(),
  fault_codes: z.array(FaultCodeSchema).default([]),
  parts: z.array(PartSchema).default([]),
  hits: z.array(PageHitSchema).default([]),
});

export const PageSchema = z.object({
  id,
  document_id: id,
  document_title: z.string(),
  number: z.number(),
  kind: z.enum(pageKinds).catch('other'),
  text: z.string(),
  image_url: z.string(),
  warnings: z.array(z.string()),
});

export const PrefetchSchema = z.object({
  equipment_model_id: id.optional(),
  fault_codes: z.array(FaultCodeSchema).default([]),
  pages: z.array(PageSchema).default([]),
  parts: z.array(PartSchema).default([]),
}).refine(({ pages, parts }) => {
  if (!parts.length) return true;
  const citations = new Map(pages.map(page => [page.id, page]));
  return parts.every(part => {
    const page = citations.get(part.page_id);
    return page?.document_id === part.document_id && page.number === part.page_number;
  });
}, 'A part does not match a downloaded manual page.');

export const ProblemSchema = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  status: z.number().optional(),
  code: z.string(),
  detail: z.string().optional(),
  errors: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
  current: z.unknown().optional(),
  degraded_features: z.array(z.string()).optional(),
  request_id: z.string().optional(),
});

export const SyncResultSchema = z.object({
  id,
  status: z.number(),
  body: z.unknown().optional(),
  problem: ProblemSchema.optional(),
});
export const SyncResponseSchema = z.object({ results: z.array(SyncResultSchema) });

export function pageOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), next_cursor: z.string().nullish() });
}

export type User = z.infer<typeof UserSchema>;
export type Tenant = z.infer<typeof TenantSchema>;
export type VerifyResponse = z.infer<typeof VerifyResponseSchema>;
export type AuthSession = z.infer<typeof AuthSessionSchema>;
export type EquipmentModel = z.infer<typeof EquipmentModelSchema>;
export type Site = z.infer<typeof SiteSchema>;
export type Asset = z.infer<typeof AssetSchema>;
export type AssetDetail = z.infer<typeof AssetDetailSchema>;
export type AssetHistoryItem = z.infer<typeof AssetHistoryItemSchema>;
export type Session = z.infer<typeof SessionSchema>;
export type Job = z.infer<typeof JobSchema>;
export type EndedDiagnosis = z.infer<typeof EndedDiagnosisSchema>;
export type JobDetail = z.infer<typeof JobDetailSchema>;
export type Quantity = z.infer<typeof QuantitySchema>;
export type Citation = z.infer<typeof CitationSchema>;
export type Hypothesis = z.infer<typeof HypothesisSchema>;
export type Conclusion = z.infer<typeof ConclusionSchema>;
export type StepCard = z.infer<typeof StepCardSchema>;
export type StoredStepCard = z.infer<typeof StoredStepCardSchema>;
export type SessionEvent = z.infer<typeof SessionEventSchema>;
export type SessionWithEvents = z.infer<typeof SessionWithEventsSchema>;
export type SessionPosition = z.infer<typeof SessionPositionSchema>;
export type StreamProgress = z.infer<typeof StreamProgressSchema>;
export type StreamError = z.infer<typeof StreamErrorSchema>;
export type PartUsed = z.infer<typeof PartUsedSchema>;
export type RefrigerantEntry = z.infer<typeof RefrigerantEntrySchema>;
export type FixRecord = z.infer<typeof FixRecordSchema>;
export type FixRecordDraft = z.infer<typeof FixRecordDraftSchema>;
export type AssetIdentification = z.infer<typeof AssetIdentificationSchema>;
export type UploadSlot = z.infer<typeof UploadSlotSchema>;
export type FaultCode = z.infer<typeof FaultCodeSchema>;
export type Part = z.infer<typeof PartSchema>;
export type PageHit = z.infer<typeof PageHitSchema>;
export type LibrarySearch = z.infer<typeof LibrarySearchSchema>;
export type Page = z.infer<typeof PageSchema>;
export type Problem = z.infer<typeof ProblemSchema>;
export type SyncResult = z.infer<typeof SyncResultSchema>;

/** Request bodies (validated by the server; typed here for the call sites). */
export type FixRecordInput = {
  service_result?: z.infer<typeof ServiceResultSchema>;
  id: string;
  symptom?: string;
  root_cause: string;
  action: string;
  notes?: string | null;
  fault_codes: string[];
  accepted_brain_conclusion: boolean;
  parts_used: { part_number: string; description?: string | null; quantity: number }[];
  refrigerant: RefrigerantEntry[];
};

export type ReadingPayload = {
  v: 1;
  for_card_seq: number;
  quantity: Quantity;
  confirmed_out_of_range: boolean;
};
export type AnswerPayload = { v: 1; for_card_seq: number; choice?: string; text?: string };
export type SkipPayload = { v: 1; for_card_seq: number; reason: SkipReason; note?: string };
export type CorrectionTarget = (
  | { corrects_seq: number; corrects_event_id?: never }
  | { corrects_event_id: string; corrects_seq?: never }
) & { expected_result_id: string };
export type CorrectionPayload = CorrectionTarget & { v: 1; replacement: ReadingPayload | AnswerPayload };
export type FeedbackPayload = {
  v: 1;
  for_card_seq: number;
  reason: FeedbackReason;
  note?: string;
  request_alternative: boolean;
};
export type PhotoPayload = { v: 1; key: string; for_card_seq?: number; caption?: string };
export type AudioPayload = { v: 1; key: string; duration_ms: number; for_card_seq?: number };
export type NotePayload = { v: 1; text: string };

export type TechEventInput =
  | { id: string; kind: 'reading'; payload: ReadingPayload; client_created_at?: string }
  | { id: string; kind: 'answer'; payload: AnswerPayload; client_created_at?: string }
  | { id: string; kind: 'skip'; payload: SkipPayload; client_created_at?: string }
  | { id: string; kind: 'correction'; payload: CorrectionPayload; client_created_at?: string }
  | { id: string; kind: 'feedback'; payload: FeedbackPayload; client_created_at?: string }
  | { id: string; kind: 'photo'; payload: PhotoPayload; client_created_at?: string }
  | { id: string; kind: 'audio'; payload: AudioPayload; client_created_at?: string }
  | { id: string; kind: 'note'; payload: NotePayload; client_created_at?: string }
  | { id: string; kind: 'resumed'; payload: { v: 1 }; client_created_at?: string };
