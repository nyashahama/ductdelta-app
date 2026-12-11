import { isUuidV7, uuidv7 } from './ids';

describe('uuidv7', () => {
  it('encodes the timestamp, version and variant', () => {
    const random = new Uint8Array(10).fill(0xff);
    const id = uuidv7(0x0190_1234_5678, () => random);
    expect(id).toBe('01901234-5678-7fff-bfff-ffffffffffff');
    expect(isUuidV7(id)).toBe(true);
  });

  it('sorts by creation time', () => {
    const zeros = () => new Uint8Array(10);
    const earlier = uuidv7(1_700_000_000_000, zeros);
    const later = uuidv7(1_700_000_000_001, zeros);
    expect(earlier < later).toBe(true);
  });

  it('rejects other UUID versions', () => {
    expect(isUuidV7('0f8fad5b-d9cb-469f-a165-70867728950e')).toBe(false);
    expect(isUuidV7('not-a-uuid')).toBe(false);
  });
});
