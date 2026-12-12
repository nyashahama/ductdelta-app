import { emptyFix, fixFromAcceptedDraft, fixFromDraft, fsmPreview, normalizeRefrigerant, toFixInput, validateFix, type FixForm } from './fixForm';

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

  it('prefills from a draft and the unit refrigerant', () => {
    const form = fixFromDraft({ root_cause: 'Bad contactor', action: 'Replace it', fault_codes: ['E1'], parts_used: [{ part_number: 'C1', quantity: 2 }] }, 'R-410A');
    expect(form.root_cause).toBe('Bad contactor');
    expect(form.fault_codes).toEqual(['E1']);
    expect(form.parts.map((p) => [p.part_number, p.quantity])).toEqual([['C1', '2']]);
    expect(form.refrigerant).toEqual([]);
    expect(form.unitRefrigerant).toBe('R-410A');
  });

  it('builds a plain summary for pasting into the FSM while offline', () => {
    expect(fsmPreview(filled, 'Carrier 48TC')).toBe(
      [
        'Unit: Carrier 48TC',
        'Cause: Failed run capacitor',
        'Action: Replaced the 45/5 µF capacitor and checked amp draw.',
        'Fault codes: E4',
        'Parts: P291-4554RS ×1 (45/5 µF capacitor)',
        'Refrigerant: R410A recovered 0 lb, charged 0.5 lb',
      ].join('\n'),
    );
  });
});

it.each(['0', '1.001', '100000000', '-2', '1e3', '9'.repeat(320)])('refuses a server-invalid part quantity %s', quantity => {
  const form = { ...filled, parts: [{ ...filled.parts[0]!, quantity }] };
  expect(validateFix(form, { symptomRequired: false }).parts).toBeTruthy();
});

it.each([['0', '0'], ['-1', '1'], ['0', '1.001'], ['1000000', '1']])('checks both refrigerant amounts before queueing %s and %s', (recovered, charged) => {
  const form = { ...filled, refrigerant: [{ ...filled.refrigerant[0]!, recovered, charged }] };
  expect(validateFix(form, { symptomRequired: false }).refrigerant).toBeTruthy();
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
    expect(fixFromAcceptedDraft(proposal, undefined, 'R-454B')).toMatchObject({
      root_cause: proposal.cause, action: proposal.action, unitRefrigerant: 'R-454B',
      parts: [{ part_number: 'F-22', quantity: '1' }],
    });
  });

  it('cannot replace the accepted cause with a blank fallback or a different model answer', () => {
    const incomplete = { root_cause: ' ', action: '', fault_codes: ['E9'], parts_used: [] };
    expect(fixFromAcceptedDraft(proposal, incomplete, null)).toMatchObject({
      root_cause: proposal.cause, action: proposal.action, parts: [{ part_number: 'F-22' }], fault_codes: ['E9'],
    });
    expect(fixFromAcceptedDraft(proposal, { ...incomplete, root_cause: 'Changed', action: 'Actual work',
      parts_used: [{ part_number: 'F-22', quantity: 2 }] }, null)).toMatchObject({
      root_cause: proposal.cause, action: 'Actual work', parts: [{ part_number: 'F-22', quantity: '2' }],
    });
  });
});
