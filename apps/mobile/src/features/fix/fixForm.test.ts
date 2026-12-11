import { emptyFix, fixFromDraft, fsmPreview, normalizeRefrigerant, toFixInput, validateFix, type FixForm } from './fixForm';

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
      parts: 'Each part needs a part number and a quantity above zero.',
      refrigerant: 'Use a refrigerant like R-410A and pounds of zero or more.',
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
