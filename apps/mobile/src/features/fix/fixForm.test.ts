import { splitVerification, withVerification, emptyFix, fixFromAcceptedCause, fsmPreview, normalizeRefrigerant, remainingFixErrors, toFixInput, validateFix, type FixForm } from './fixForm';

const filled: FixForm = {
  ...emptyFix(),
  root_cause: ' Failed run capacitor ',
  action: 'Replaced the 45/5 µF capacitor and checked amp draw.',
  fault_codes: ['E4'],
  parts: [{ key: 'a', part_number: 'P291-4554RS', description: '45/5 µF capacitor', quantity: '1' }],
  refrigerant: [{ key: 'b', refrigerant: 'r410a', recovered: '0', charged: '0.5' }],
  notes: '',
};

describe('validateFix', () => {
  it('needs a cause and an action', () => {
    expect(validateFix(emptyFix(), { symptomRequired: false })).toEqual({
      root_cause: 'Say what caused the fault.',
      action: 'Say what you did.',
    });
  });

  it('needs a symptom only when the job has none', () => {
    expect(validateFix(filled, { symptomRequired: true }).symptom).toBe('Describe the symptom.');
    expect(validateFix(filled, { symptomRequired: false })).toEqual({});
  });

  it('checks parts and refrigerant rows', () => {
    const bad: FixForm = {
      ...filled,
      parts: [{ key: 'a', part_number: '', description: '', quantity: '0' }],
      refrigerant: [{ key: 'b', refrigerant: 'freon', recovered: '-1', charged: 'x' }],
    };
    expect(validateFix(bad, { symptomRequired: false })).toEqual({
      parts: { key: 'a', field: 'part_number', message: expect.any(String) },
      refrigerant: { key: 'b', field: 'refrigerant', message: expect.any(String) },
    });
  });
});

it('keeps feedback on the submitted rows and waits to flag a new part or refrigerant entry', () => {
  const blankPart = { key: 'first', part_number: '', description: '', quantity: '1' };
  const blankGas = { key: 'gas', refrigerant: '', recovered: '0', charged: '0' };
  const form = { ...emptyFix(), parts: [blankPart], refrigerant: [blankGas] };
  const check = (report: FixForm) => validateFix(report, { symptomRequired: true });
  const submitted = check(form);
  expect(remainingFixErrors(form, submitted)).toEqual(submitted);
  const changed = { ...filled, symptom: 'No cooling', parts: [{ ...blankPart, key: 'second' }], refrigerant: [{ ...blankGas, key: 'other' }] };
  expect(remainingFixErrors(changed, submitted)).toEqual({});
  expect(check(changed)).toMatchObject({ parts: { key: 'second' }, refrigerant: { key: 'other' } });
  expect(remainingFixErrors(changed, check(changed))).toEqual(check(changed));
  expect(remainingFixErrors({ ...changed, root_cause: '' }, { action: 'Say what you did.' })).toEqual({});
});

describe('toFixInput', () => {
  it('trims, drops empty optional fields and converts numbers', () => {
    expect(toFixInput(filled, { id: 'fix-1', accepted: true })).toEqual({
      id: 'fix-1',
      root_cause: 'Failed run capacitor',
      action: 'Replaced the 45/5 µF capacitor and checked amp draw.',
      notes: null,
      fault_codes: ['E4'],
      accepted_brain_conclusion: true,
      parts_used: [{ part_number: 'P291-4554RS', description: '45/5 µF capacitor', quantity: 1 }],
      refrigerant: [{ refrigerant: 'R410A', recovered_lb: 0, charged_lb: 0.5 }],
    });
  });

  it('sends the symptom only when given', () => {
    expect(toFixInput({ ...filled, symptom: ' Warm air ' }, { id: 'fix-1', accepted: false }).symptom).toBe('Warm air');
    expect(toFixInput(filled, { id: 'fix-1', accepted: false })).not.toHaveProperty('symptom');
  });
});

describe('helpers', () => {
  it('normalises refrigerant names', () => {
    expect(normalizeRefrigerant(' r-410a ')).toBe('R-410A');
    expect(normalizeRefrigerant('R22')).toBe('R22');
  });

  it('includes the same unit, symptom and repair as the server in an offline handoff', () => {
    const summary = fsmPreview({ ...filled, notes: 'Tested.\n  Confirmed.' }, {
      unitName: 'Carrier 48TC', serial: 'AC2291047', defaultSymptom: 'Fan runs,\n no cooling',
    });
    expect(summary).toBe([
      'Unit: Carrier 48TC (S/N AC2291047)',
      'Symptom: Fan runs, no cooling',
      'Fault codes: E4',
      'Root cause: Failed run capacitor',
      'Action taken: Replaced the 45/5 µF capacitor and checked amp draw.',
      'Parts used: P291-4554RS (45/5 µF capacitor) x1',
      'Refrigerant: R410A recovered 0 lb / charged 0.5 lb',
      'Notes: Tested. Confirmed.',
    ].join('\n'));
  });

  it('uses the technician’s own symptom and never treats part of a field as a new heading', () => {
    const summary = fsmPreview({ ...filled, symptom: 'Outdoor fan', action: 'Ran\t test.\nNotes: old',
      parts: [], refrigerant: [], fault_codes: [] }, {
      unitName: 'Carrier\n48TC', serial: '  ', defaultSymptom: 'From dispatch',
    });
    expect(summary.split('\n')).toEqual([
      'Unit: Carrier 48TC (S/N N/A)', 'Symptom: Outdoor fan', 'Root cause: Failed run capacitor', 'Action taken: Ran test. Notes: old',
    ]);
  });

  it('uses the same 1,500-code-point limit without splitting a character', () => {
    const summary = fsmPreview({ ...filled, action: '🌡'.repeat(1500) }, { unitName: 'AR-48', defaultSymptom: 'No air' });
    expect(Array.from(summary)).toHaveLength(1500);
    expect(summary.endsWith('🌡…')).toBe(true);
  });
});

it.each([
  ['0', /at least 0[.]01/],
  ['-1', /at least 0[.]01/],
  ['', /enter a quantity/i],
  ['12,456', /decimal/],
  ['1e3', /decimal/],
  ['100000000', /99,999,999[.]99/],
] as const)('guides a technician correcting a quantity of %s', (quantity, guidance) => {
  const form = { ...filled, parts: [{ ...filled.parts[0]!, quantity }] };
  const issue = validateFix(form, { symptomRequired: false }).parts;
  expect(issue?.field).toBe('quantity');
  expect(issue?.message).toMatch(guidance);
});

it.each(['0', '1.001', '100000000', '-2', '1e3', '9'.repeat(320)])('refuses a server-invalid part quantity %s', quantity => {
  const form = { ...filled, parts: [{ ...filled.parts[0]!, quantity }] };
  expect(validateFix(form, { symptomRequired: false }).parts).toBeTruthy();
});

it.each([
  ['0', '0', 'charged', /recovered or charged/i],
  ['-1', '1', 'recovered', /at least 0/],
  ['0', '1.001', 'charged', /2 decimal/],
  ['1000000', '1', 'recovered', /[Mm]aximum 999,999[.]99/],
  ['1', '', 'charged', /enter .*0/i],
] as const)('points to the bad weight and explains the correction for %s and %s', (recovered, charged, field, advice) => {
  const form = { ...filled, refrigerant: [{ ...filled.refrigerant[0]!, recovered, charged }] };
  const issue = validateFix(form, { symptomRequired: false }).refrigerant;
  expect(issue?.field).toBe(field);
  expect(issue?.message).toMatch(advice);
});

it('checks the fault code the server will receive after uppercasing and deduplication', () => {
  const check = (pendingCode: string, fault_codes: string[] = []) =>
    validateFix({ ...filled, fault_codes, pendingCode }, { symptomRequired: true }).fault_codes;
  expect(check('E'.repeat(39) + 'ß')).toMatch(/40 characters/);
  expect(check('E'.repeat(38) + 'ß')).toBeUndefined();
  expect(check('🌡'.repeat(40))).toBeUndefined();
  expect(check('', ['E'.repeat(41)])).toMatch(/40 characters/);
  const full = Array.from({ length: 20 }, (_, index) => 'E' + index);
  expect(check('e9', full)).toBeUndefined();
  expect(check('e20', full)).toMatch(/Remove a code/);
});

it('accepts decimal keypad commas and keeps a final typed fault code even if Add was not pressed', () => {
  const form = { ...filled, pendingCode: ' e9 ', parts: [{ ...filled.parts[0]!, quantity: '99999999.99' }],
    refrigerant: [{ ...filled.refrigerant[0]!, recovered: '999999,99', charged: ',25' }] };
  expect(validateFix(form, { symptomRequired: false })).toEqual({});
  const input = toFixInput(form, { id: 'repair', accepted: false });
  expect(input.refrigerant[0]).toMatchObject({ recovered_lb: 999999.99, charged_lb: 0.25 });
  expect(input.parts_used[0]?.quantity).toBe(99999999.99);
  expect(input.fault_codes).toEqual(['E4', 'E9']);
  expect(toFixInput({ ...form, pendingCode: 'e4' }, { id: 'repair', accepted: false }).fault_codes).toEqual(['E4']);
});

describe('reviewing an accepted conclusion', () => {
  const proposal = { cause: 'Confirmed fan fault', action: 'Inspect the fan', confidence: 0.81,
    parts: [{ part_number: 'F-22', description: 'Fan' }] };

  it('uses the accepted evidence when the server has not received the decision yet', () => {
    expect(fixFromAcceptedCause(proposal, 'R-454B')).toMatchObject({
      root_cause: proposal.cause, action: '', unitRefrigerant: 'R-454B', parts: [],
    });
  });

  it('ignores suggested work, materials and codes even when an older server includes them', () => {
    const extra = { ...proposal, root_cause: 'Changed', fault_codes: ['E9'],
      parts_used: [{ part_number: 'F-22', quantity: 2 }] };
    const initial = fixFromAcceptedCause(extra, null);
    expect(initial).toMatchObject({
      root_cause: proposal.cause, action: '', parts: [], fault_codes: [], notes: '',
    });
    expect(initial.verification).toBeUndefined();
    expect(validateFix(initial, { symptomRequired: false })).toMatchObject({
      action: expect.any(String),
    });
  });
});

it('sends the service check and previews the same result the office will see', () => {
  const form = { ...filled, service_result: 'restored' as const };
  expect(toFixInput(form, { id: 'test', accepted: false }).service_result).toBe('restored');
  expect(fsmPreview(form, { unitName: 'Fan', defaultSymptom: 'Stopped' })).toContain('Service at visit: Repaired and checked');
  expect(toFixInput(filled, { id: 'old', accepted: false })).not.toHaveProperty('service_result');
});

it('keeps a single check when a technician edits a saved verification', () => {
  const parsed = splitVerification('Verification: First test\nInternal detail');
  expect(parsed).toEqual({ verification: 'First test', notes: 'Internal detail' });
  const amended = withVerification({ ...filled, ...parsed, verification: 'Second test' });
  expect(amended.notes).toBe('Verification: Second test\nInternal detail');
  expect(splitVerification('Existing note')).toEqual({ notes: 'Existing note' });
  expect(withVerification({ ...filled, verification: ' ' }).notes).toBe('');
});
