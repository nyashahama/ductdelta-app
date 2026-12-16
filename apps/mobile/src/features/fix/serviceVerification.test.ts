import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkVerification } from './fixForm';
import { customerRepair, serviceSummary } from './fixRecord';

const file = join(__dirname, '../../../../../internal/domain/testdata/service-verification.json');
const samples: { noCheck: string[]; placeholder: string[]; checked: string[] } = JSON.parse(readFileSync(file, 'utf8'));

it.each([...samples.noCheck, ...samples.placeholder])('withholds a restoration claim for “%s” on this phone', verification => {
  const form = { service_result: 'restored' as const, verification };
  for (const measured of [false, true]) {
    expect(checkVerification(form, measured)).toBeTruthy();
    const reading = measured ? 'Repair check (step 1, ref 1): 3 A before, 2 A after.\n' : '';
    const saved = { ...form, action: 'Inspected cover', notes: reading + 'Verification: ' + verification,
      fsm_summary: 'Action taken: Inspected cover\nService at visit: Repaired and checked' };
    expect(customerRepair(saved)).toBe('Work performed: Inspected cover');
    expect(serviceSummary(saved)).toBe('Action taken: Inspected cover');
  }
});

it.each(samples.checked)('accepts the explicit result “%s”', verification => {
  expect(checkVerification({ service_result: 'restored', verification }, false)).toBeUndefined();
});

it('retains a reason for being unable to verify and rejects bare placeholders', () => {
  for (const verification of samples.noCheck) {
    expect(checkVerification({ service_result: 'unverified', verification }, false)).toBeUndefined();
  }
  for (const verification of samples.placeholder) {
    expect(checkVerification({ service_result: 'unverified', verification }, true)).toBeTruthy();
  }
});
