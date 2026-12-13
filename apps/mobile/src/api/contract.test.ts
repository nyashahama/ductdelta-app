/**
 * Keeps the app's hand-written schemas in step with design/openapi.yaml.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'yaml';
import type { z } from 'zod';

import { endpointCatalog } from './endpoints';
import * as s from './schemas';

type Json = Record<string, unknown>;

const spec = parse(readFileSync(join(__dirname, '../../../../design/openapi.yaml'), 'utf8')) as Json;
const components = (spec.components as Json).schemas as Record<string, Json>;
const parameters = (spec.components as Json).parameters as Record<string, Json>;

function resolve(node: Json): Json {
  const ref = node.$ref;
  if (typeof ref !== 'string') {
    return node;
  }
  const [, , kind, name] = ref.split('/');
  const target = kind === 'parameters' ? parameters[name!] : components[name!];
  if (!target) {
    throw new Error(`unresolved ${ref}`);
  }
  return resolve(target);
}

/** Merges allOf branches into one object schema. */
function flatten(node: Json): { required: Set<string>; properties: Record<string, Json> } {
  const schema = resolve(node);
  const required = new Set<string>((schema.required as string[] | undefined) ?? []);
  const properties: Record<string, Json> = { ...((schema.properties as Record<string, Json>) ?? {}) };
  for (const branch of (schema.allOf as Json[] | undefined) ?? []) {
    const inner = flatten(branch);
    inner.required.forEach((key) => required.add(key));
    Object.assign(properties, inner.properties);
  }
  return { required, properties };
}

function enumOf(node: Json): string[] {
  const schema = resolve(node);
  return ((schema.enum as (string | null)[]) ?? []).filter((v): v is string => v !== null);
}

describe('enumerations', () => {
  const cases: [string, readonly string[], Json][] = [
    ['Unit', s.units, components.Unit!],
    ['StepKind', s.stepKinds, components.StepKind!],
    ['SessionStatus', s.sessionStatuses, components.SessionStatus!],
    ['JobStatus', s.jobStatuses, components.JobStatus!],
    ['Outcome', s.outcomes, components.Outcome!],
    ['Role', s.roles, components.Role!],
    ['PageKind', s.pageKinds, components.PageKind!],
    ['EventKind', s.eventKinds, components.EventKind!],
    ['SessionPosition.position', s.positions, flatten(components.SessionPosition!).properties.position!],
    ['StreamProgress.stage', s.progressStages, flatten(components.StreamProgress!).properties.stage!],
    ['StreamError.code', s.streamErrorCodes, flatten(components.StreamError!).properties.code!],
    ['EquipmentModel.kind', s.equipmentKinds, flatten(components.EquipmentModel!).properties.kind!],
    ['SkipPayload.reason', s.skipReasons, flatten(components.SkipPayload!).properties.reason!],
    ['FeedbackPayload.reason', s.feedbackReasons, flatten(components.FeedbackPayload!).properties.reason!],
  ];
  it.each(cases)('%s matches the contract', (_name, local, remote) => {
    expect([...local].sort()).toEqual(enumOf(remote).sort());
  });

  it('abandon reasons match the request body', () => {
    const body = (((((spec.paths as Json)['/v1/sessions/{id}/abandon'] as Json).post as Json).requestBody as Json).content as Json)[
      'application/json'
    ] as Json;
    const reason = flatten(body.schema as Json).properties.reason!;
    expect([...s.abandonReasons].sort()).toEqual(enumOf(reason).sort());
  });
});

describe('ended diagnoses on the workday and job', () => {
  const time = '2026-12-12T11:20:03Z';
  const job = { id: 'job', status: 'in_progress', opened_at: time, version: 1 };
  const current = { id: 'next', job_id: job.id, status: 'active', created_at: time };
  const links = { session: current, asset: null, fix_record_id: null, fix_record_ids: [] };
  const prior = { id: 'first', job_id: job.id, ended_at: time, reason: 'idle_timeout' };

  it('keeps the live diagnosis separate from older visits and accepts earlier servers', () => {
    const details = { ...links, ended_diagnoses: [{ ...prior, note: 'do not copy' }] };
    const expected = { ...job, ...links, ended_diagnoses: [prior] };
    expect(s.JobDetailSchema.parse({ ...job, ...details })).toEqual(expected);
    expect(s.WorkdayJobSchema.parse({ ...job, details })).toEqual(expected);
    expect(s.JobDetailSchema.parse({ ...job, ...links })).toEqual({ ...job, ...links });
    expect(s.WorkdayJobSchema.parse({ ...job, details: links })).toEqual({ ...job, ...links });
  });

  it.each([{ job_id: 'other' }, { id: current.id }, { id: '' }])('refuses a mismatched log %p', change => {
    const details = { ...links, ended_diagnoses: [{ ...prior, ...change }] };
    expect(s.JobDetailSchema.safeParse({ ...job, ...details }).success).toBe(false);
    expect(s.WorkdayJobSchema.safeParse({ ...job, details }).success).toBe(false);
  });
});

describe('response schemas', () => {
  const cases: [string, z.ZodObject][] = [
    ['User', s.UserSchema],
    ['Tenant', s.TenantSchema],
    ['AuthSession', s.AuthSessionSchema],
    ['EquipmentModel', s.EquipmentModelSchema],
    ['Site', s.SiteSchema],
    ['Asset', s.AssetSchema],
    ['Session', s.SessionSchema],
    ['Job', s.JobSchema],
    ['JobDetail', s.JobDetailSchema],
    ['EndedDiagnosis', s.EndedDiagnosisSchema],
    ['Citation', s.CitationSchema],
    ['StepCard', s.StepCardSchema],
    ['StoredStepCard', s.StoredStepCardSchema],
    ['SessionEvent', s.SessionEventSchema],
    ['SessionPosition', s.SessionPositionSchema],
    ['StreamProgress', s.StreamProgressSchema],
    ['StreamError', s.StreamErrorSchema],
    ['RepairConflict', s.RepairConflictSchema],
    ['FixRecord', s.FixRecordSchema],
    ['FixRecordDraft', s.FixRecordDraftSchema],
    ['AssetIdentification', s.AssetIdentificationSchema],
    ['AssetHistoryEntry', s.AssetHistoryItemSchema],
    ['FaultCode', s.FaultCodeSchema],
    ['Part', s.PartSchema],
    ['PageHit', s.PageHitSchema],
    ['Page', s.PageSchema],
    ['Problem', s.ProblemSchema],
  ];

  it.each(cases)('%s reads every required field', (name, schema) => {
    const { required } = flatten(components[name]!);
    const missing = [...required].filter((key) => !(key in schema.shape));
    expect(missing).toEqual([]);
  });

  it.each(cases)('%s demands only fields the server must send', (name, schema) => {
    const { required, properties } = flatten(components[name]!);
    const demanded = Object.entries(schema.shape)
      .filter(([, field]) => !(field as z.ZodType).safeParse(undefined).success)
      .map(([key]) => key);
    const unknown = demanded.filter((key) => !(key in properties));
    const optional = demanded.filter((key) => !required.has(key));
    expect({ unknown, optional }).toEqual({ unknown: [], optional: [] });
  });
});

describe('endpoints', () => {
  const paths = spec.paths as Record<string, Record<string, Json>>;

  it.each(endpointCatalog.map((e) => [`${e.method} ${e.path}`, e] as const))('%s exists', (_label, endpoint) => {
    const operation = paths[endpoint.path]?.[endpoint.method.toLowerCase()];
    expect(operation).toBeDefined();
    const declared = new Set(
      ((operation!.parameters as Json[] | undefined) ?? [])
        .map(resolve)
        .filter((p) => p.in === 'query')
        .map((p) => p.name as string),
    );
    const undeclared = (endpoint.query ?? []).filter((name) => !declared.has(name));
    expect(undeclared).toEqual([]);
  });
});
