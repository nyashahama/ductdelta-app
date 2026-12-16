import type { OutboxRow } from '@/offline/outbox';

import { canRetry, describeMutation, describeProblem, readableFields, reportFields, serverCopy, serverMessage } from './describeMutation';

function row(overrides: Partial<OutboxRow>): OutboxRow {
  return {
    seq: 1,
    id: 'm1',
    resource_id: 'r1',
    method: 'POST',
    path: '/v1/jobs',
    if_match: null,
    idempotency_key: null,
    body_json: '{}',
    status: 'needs_attention',
    attempts: 0,
    last_status_code: 422,
    last_error: 'validation_failed: reported fault is too long',
    server_current: null,
    created_at: '2026-12-11T09:00:00Z',
    ...overrides,
  };
}

describe('describeMutation', () => {
  it.each([
    [{ path: '/v1/jobs', body_json: '{"id":"j1","reported_fault":"No cooling upstairs"}' }, 'New job', 'No cooling upstairs'],
    [{ path: '/v1/jobs/j1', method: 'PATCH' as const, body_json: '{"asset_id":"a1"}' }, 'Unit for a job', null],
    [{ path: '/v1/jobs/j1/cancel' }, 'Cancel a job', null],
    [{ path: '/v1/jobs/j1/close', body_json: '{"fix_record":{"root_cause":"Failed capacitor"}}' }, 'Fix record', 'Failed capacitor'],
    [{ path: '/v1/sites', body_json: '{"name":"Riverside Dental"}' }, 'New site', 'Riverside Dental'],
    [{ path: '/v1/assets', body_json: '{"manufacturer_text":"Carrier","model_text":"48TC"}' }, 'New unit', 'Carrier 48TC'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"reading","payload":{"quantity":{"value":4.2,"unit":"VAC"}}}' }, 'Reading', '4.2 V AC'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"audio","payload":{"key":"private"}}' }, 'Voice note', null],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"audio","payload":{"key":"private","for_card_seq":3}}' }, 'Voice answer', null],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"answer","payload":{"choice":"Yes"}}' }, 'Answer', 'Yes'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"correction","payload":{"replacement":{"quantity":{"value":3.1,"unit":"uF"}}}}' }, 'Correction', '3.1 µF'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"correction","payload":{"replacement":{"text":"Moves freely"}}}' }, 'Correction', 'Moves freely'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"note","payload":{"text":"Filter clogged"}}' }, 'Note', 'Filter clogged'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"photo","payload":{}}' }, 'Photo', null],
    [{ path: '/v1/sessions', body_json: '{"symptom":"Weak airflow"}' }, 'Start diagnosis', 'Weak airflow'],
    [{ path: '/v1/sessions/s1/conclusion', body_json: '{"decision":"accept"}' }, 'Accept diagnosis', null],
    [{ path: '/v1/sessions/s1/conclusion', body_json: '{"decision":"reject","reason":"Already checked"}' }, 'Request another check', 'Already checked'],
    [{ path: '/v1/sessions/s1/conclusion' }, 'Diagnosis decision', null],
    [{ path: '/v1/sessions/s1/abandon' }, 'End diagnosis', null],
    [{ path: '/v1/sessions/s1/abandon', body_json: '{"reason":"wrong_asset","note":"Look upstairs"}' }, 'End diagnosis', 'Wrong unit · Look upstairs'],
    [{ path: '/v1/sessions/s1/abandon', body_json: '{"reason":"constructor","note":"Office"}' }, 'End diagnosis', 'Office'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"skip","payload":{"reason":"no_access"}}' }, 'Skip step', "Can't reach it"],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"feedback","payload":{"reason":"already_checked","note":"Yesterday"}}' }, 'Feedback on a step', 'Already checked this · Yesterday'],
    [{ path: '/v1/sessions/s1/events', body_json: '{"kind":"__proto__"}' }, 'Diagnosis step', null],
    [{ path: '/v1/sessions/s1/close', body_json: '{"fix_record":{"root_cause":"Low charge"}}' }, 'Fix record', 'Low charge'],
    [{ path: '/v1/unknown' }, 'Change', null],
  ])('labels %j', (overrides, title, detail) => {
    expect(describeMutation(row(overrides))).toEqual({ title, detail });
  });
});

describe('refused cancellations', () => {
  const cancel = row({ path: '/v1/jobs/r1/cancel', last_status_code: 412 });

  it('identifies the updated job by its work order and fault, including when one is missing', () => {
    const label = (values: object) => describeMutation({ ...cancel, server_current: JSON.stringify({ id: 'r1', ...values }) }).detail;
    expect(label({ external_ref: 'D-48', reported_fault: 'Pump stopped' })).toBe('Work order D-48 · Pump stopped');
    expect(label({ external_ref: 'D-49' })).toBe('Work order D-49');
    expect(label({ reported_fault: '  Loud fan ' })).toBe('Updated job · Loud fan');
    expect(label({})).toBeNull();
  });

  it('never labels one request with another job, an unreadable record or a permission denial', () => {
    const other = JSON.stringify({ id: 'r2', reported_fault: 'Other visit' });
    for (const server_current of [other, 'not json', null]) {
      expect(describeMutation({ ...cancel, server_current }).detail).toBeNull();
    }
    expect(describeMutation({ ...cancel, last_status_code: 403, resource_id: 'r2', path: '/v1/jobs/r2/cancel', server_current: other }).detail).toBeNull();
  });
});

describe('matching job and unit conflicts', () => {
  const current = {
    id: 'existing', site_id: 'store', site_name: 'West Laundry', site_version: 7, version: 2, has_manuals: true,
    manufacturer_text: 'Aurora', model_text: 'AR-48', serial: 'Ac23', voltage: '208 V',
    nameplate_photo_key: 'tenant/private/plate.jpeg', operator_only: 'Never show this',
  };
  const duplicate = row({ path: '/v1/assets', last_status_code: 409, server_current: JSON.stringify(current),
    body_json: JSON.stringify({ manufacturer_text: '  AURORA ', serial: 'Ac23', model_text: 'AR-45' }) });

  it('compares the existing model and site using the same manufacturer and exact serial as identification', () => {
    expect(describeProblem(duplicate)).toMatch(/serial number.*already on file/);
    const fields = readableFields(serverCopy(duplicate), s => s);
    expect(fields).toContainEqual(['Site name', 'West Laundry']);
    expect(fields).toContainEqual(['Serial number', 'Ac23']);
    expect(JSON.stringify(fields)).toContain('AR-48');
    expect(JSON.stringify(fields)).not.toMatch(/private|Never show|Site version|Has manuals|store|existing/);
  });

  it.each([
    { serial: 'AC23' }, { serial: null }, { manufacturer_text: 'Aurora Plus' },
    { manufacturer_text: null }, { site_name: ['Mixed'] },
  ])('withholds unrelated or damaged unit information %j', change => {
    const refused = { ...duplicate, server_current: JSON.stringify({ ...current, ...change }) };
    expect(serverCopy(refused)).toBeNull();
    expect(describeProblem(refused)).not.toMatch(/already on file/);
  });

  it('withholds the server copy if the local identifiers are missing or access was refused', () => {
    for (const change of [{ body_json: '{}' }, { body_json: 'not json' }, { last_status_code: 403 }, { server_current: 'unreadable' }]) {
      expect(serverCopy({ ...duplicate, ...change })).toBeNull();
      expect(describeProblem({ ...duplicate, ...change })).not.toMatch(/already on file/);
    }
  });

  it('only compares job edits with the requested job and ignores metadata and unexpected fields', () => {
    const change = row({ method: 'PATCH', path: '/v1/jobs/r1', last_status_code: 412,
      server_current: JSON.stringify({ id: 'r1', reported_fault: 'Fan noisy', version: 7, private: 'Hidden' }) });
    expect(readableFields(serverCopy(change), s => s)).toEqual([['Reported fault', 'Fan noisy']]);
    expect(serverCopy({ ...change, resource_id: 'other' })).toBeNull();
    expect(serverCopy({ ...change, last_status_code: 403 })).toBeNull();
    expect(serverCopy({ ...change, server_current: '{"id":"different","reported_fault":"Other job"}' })).toBeNull();
  });
});

describe('describeProblem', () => {

  it('explains conflicts, dependencies and refusals in plain words', () => {
    expect(describeProblem(row({ last_status_code: 412 }))).toMatch(/changed on the server/);
    expect(describeProblem(row({ last_status_code: 409 }))).toMatch(/changed on the server/);
    expect(describeProblem(row({ last_status_code: 424 }))).toMatch(/earlier change/);
    expect(describeProblem(row({ last_status_code: 403 }))).toMatch(/no longer allowed/);
    expect(describeProblem(row({ last_status_code: 404 }))).toMatch(/no longer exists/);
    expect(describeProblem(row({ last_status_code: 422 }))).toBe('Reported fault is too long');
    expect(describeProblem(row({ last_status_code: 400, last_error: null }))).toMatch(/could not accept/);
  });
});

describe('serverMessage', () => {
  it('drops the machine code and starts with a capital', () => {
    expect(serverMessage('version_mismatch: Someone else changed this record.')).toBe('Someone else changed this record.');
    expect(serverMessage('validation_failed: reported fault is too long')).toBe('Reported fault is too long');
    expect(serverMessage('Plain words stay as they are')).toBe('Plain words stay as they are');
    expect(serverMessage(null)).toBeNull();
  });
});

describe('canRetry', () => {
  it('does not let a held repair skip the earlier rejected change', () => {
    const first = row({ seq: 7, last_status_code: 409 });
    const held = row({ id: 'next', seq: 8, last_status_code: 424 });
    expect(canRetry(held, [first, held])).toBe(false);
    expect(canRetry(held, [{ ...first, resource_id: 'different' }, held])).toBe(true);
  });

  it('does not offer a retry that would meet the same conflict', () => {
    expect(canRetry(row({ last_status_code: 412 }))).toBe(false);
    expect(canRetry(row({ last_status_code: 409 }))).toBe(false);
    expect(canRetry(row({ last_status_code: 422 }))).toBe(true);
    expect(canRetry(row({ last_status_code: 424 }))).toBe(true);
  });
});

it('keeps a refused report readable and usable outside the app without internal labels or IDs', () => {
  const report = { id: '0190a6e4-0000-7000-8000-000000000001', root_cause: 'Loose grille', action: 'Fastened the grille',
    accepted_brain_conclusion: false, parts_used: [{ part_number: 'AC-22', quantity: 2 }], notes: 'Inspected all rooms' };
  expect(reportFields(report, s => s)).toEqual([
    ['Root cause', 'Loose grille'], ['Work completed', 'Fastened the grille'], ['Accepted diagnosis', 'no'],
    ['Part 1 › part number', 'AC-22'], ['Part 1 › quantity', '2'], ['Service notes', 'Inspected all rooms'],
  ]);
  for (const path of ['/v1/jobs/job/close', '/v1/sessions/session/close']) {
    expect(describeProblem(row({ path, last_status_code: 409 }))).toMatch(/check the job and unit/i);
  }
});

it('keeps a failed verification and private notes without claiming service was restored in a copied report', () => {
  const notes = 'Repair check (step 3): 1 Pa before, 2 Pa after.\nVerification: Test failed.\nReturn with lead';
  const fields = (service_result: string, notes?: string) => reportFields({ service_result, notes }, s => s);
  expect(fields('restored', notes)).toEqual([['Service result', 'Needs review'], ['Service notes', notes]]);
  expect(fields('restored')).toEqual([['Service result', 'Needs review']]);
  expect(fields('restored', 'Verification: Fan ran for two cycles')[0]).toEqual(['Service result', 'Repaired and checked']);
  expect(fields('unverified', 'Verification: Site closed')[0]).toEqual(['Service result', 'Unable to verify']);
});

describe('readableFields', () => {
  const at = (iso: string) => `at ${iso.slice(0, 10)}`;

  it('keeps every line of a repair with many parts for review', () => {
    const repair = { parts_used: Array.from({ length: 30 }, (_, index) => ({ part_number: 'PART-' + index, quantity: 1 })), notes: 'Final reading' };
    const lines = readableFields(repair, at);
    expect(lines.at(-1)).toEqual(['Notes', 'Final reading']);
    expect(lines).toContainEqual(['Parts used 30 › part number', 'PART-29']);
  });

  it('keeps what a person can read and skips identifiers, versions and blanks', () => {
    const job = {
      id: '01a26596-3f5b-7683-9eb0-2e71d1c8e09e',
      assigned_to: '01a26596-3f5b-7689-aedd-0052705d93f5',
      asset_id: null,
      external_ref: null,
      reported_fault: 'Front desk thermostat: customer called back',
      status: 'open',
      opened_at: '2026-12-11T14:41:15.163455Z',
      closed_at: null,
      version: 2,
      parts: [],
    };
    expect(readableFields(job, at)).toEqual([
      ['Reported fault', 'Front desk thermostat: customer called back'],
      ['Status', 'Open'],
      ['Opened at', 'at 2026-12-11'],
    ]);
  });

  it('names the fields used to compare equipment without rewriting the technician’s values', () => {
    expect(readableFields({
      manufacturer_text: 'Aurora', model_text: 'AR_48', serial: 'open', status: 'in_progress',
      external_ref: 'North_123', reported_fault: 'in_progress', expected_fix_count: 0, site_version: 2,
    }, at)).toEqual([
      ['Manufacturer', 'Aurora'], ['Model', 'AR_48'], ['Serial number', 'open'], ['Status', 'In progress'],
      ['Work order', 'North_123'], ['Reported fault', 'in_progress'],
    ]);
  });

  it('walks nested records and lists, and says yes or no', () => {
    const body = { fix_record: { root_cause: 'Failed capacitor', parts: [{ part_number: 'CAP-4505', quantity: 1 }] }, callback: false };
    expect(readableFields(body, at)).toEqual([
      ['Fix record › root cause', 'Failed capacitor'],
      ['Fix record › parts 1 › part number', 'CAP-4505'],
      ['Fix record › parts 1 › quantity', '1'],
      ['Callback', 'no'],
    ]);
  });

  it('preserves a timestamp or serial pasted into free text and formats only recorded times', () => {
    const pasted = '2026-12-11T14:41:15Z found a loose connection';
    const serial = '0190a6e4-0000-7000-8000-000000000001';
    expect(reportFields({ id: serial, notes: pasted, parts_used: [{ part_number: serial }] }, at)).toEqual([
      ['Service notes', pasted], ['Part 1 › part number', serial],
    ]);
  });

  it.each([
    ['photo', 5, 'Step photo'], ['photo', undefined, 'Visit photo'],
    ['audio', 5, 'Voice answer'], ['audio', undefined, 'Voice note'],
  ] as const)('describes refused %s evidence for step %s without internal references', (kind, step, title) => {
    for (const key of ['local://ref', 't/example/uploads/object.jpeg']) {
      const fields = readableFields({
        kind, id: '0190a6e4-0000-7000-8000-000000000001', payload: { v: 1, key, for_card_seq: step },
        client_created_at: '2026-12-11T14:41:15Z',
      }, at);
      expect(fields).toEqual([['Evidence', title], ['Recorded', 'at 2026-12-11']]);
    }
  });

  it.each([
    [396, 'Less than a second'], [1064, '1 second'], [4855, '5 seconds'],
    [59970, '1 minute'], [61470, '1 minute 1 second'], [93000, '1 minute 33 seconds'], [120000, '2 minutes'],
  ] as const)('identifies a %i ms clip before retry and in its details', (ms, duration) => {
    const body = { kind: 'audio', payload: { for_card_seq: 4, key: 'local://mic', duration_ms: ms } };
    const change = row({ path: '/v1/sessions/s1/events', body_json: JSON.stringify(body) });
    expect(describeMutation(change)).toEqual({ title: 'Voice answer', detail: duration });
    expect(readableFields(body, at)).toEqual([['Evidence', 'Voice answer'], ['Length', duration]]);
  });

  it('omits invalid lengths and leaves typed numbers alone', () => {
    for (const duration_ms of [null, '4855', -100, 0, 10.2, 120001]) {
      const body = { kind: 'audio', payload: { key: 'local://mic', duration_ms } };
      expect(readableFields(body, at)).toEqual([['Evidence', 'Voice note']]);
      expect(describeMutation(row({ path: '/v1/sessions/s1/events', body_json: JSON.stringify(body) })).detail).toBeNull();
    }
    expect(readableFields({ text: '4855 ms' }, at)).toEqual([['Text', '4855 ms']]);
  });

  it('describes a saved nameplate on a rejected unit without displaying its storage path', () => {
    expect(readableFields({ nameplate_photo_key: 't/example/uploads/plate.jpg', serial: 'AR48' }, at))
      .toEqual([['Evidence', 'Nameplate photo'], ['Serial number', 'AR48']]);
  });

  it('keeps the original reading together with the meter unit', () => {
    expect(readableFields({
      kind: 'reading', payload: { v: 1, quantity: { value: 4.2, unit: 'VAC' }, for_card_seq: 4, text: 'Prior to first start' },
    }, at)).toEqual([['Kind', 'reading'], ['Reading', '4.2 V AC'], ['Text', 'Prior to first start']]);
  });

  it('returns nothing for an empty change', () => {
    expect(readableFields({}, at)).toEqual([]);
  });
});

it('offers a new upload only for the missing server file', () => {
  const expired = row({ last_status_code: 404, last_error: 'upload_not_found: Upload missing' });
  expect(describeProblem(expired)).toMatch(/try again.*this phone/i);
  expect(canRetry(expired)).toBe(true);
  expect(describeProblem({ ...expired, last_error: 'not_found: No access' })).toMatch(/no longer exists/);
});

it('distinguishes a lost local attachment from a deleted server record', () => {
  const missing = row({ last_status_code: 410, last_error: 'file_missing: File was removed' });
  expect(describeProblem(missing)).toContain('photo or recording');
  expect(canRetry(missing)).toBe(false);
});
