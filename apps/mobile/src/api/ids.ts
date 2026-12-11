import { getRandomValues } from 'expo-crypto';

type RandomSource = (length: number) => Uint8Array;

const secureRandom: RandomSource = (length) => getRandomValues(new Uint8Array(length));

/**
 * Returns a time-ordered UUID (RFC 9562 version 7). The server requires these
 * for every client-created record, mutation and idempotency key.
 */
export function uuidv7(now: number = Date.now(), random: RandomSource = secureRandom): string {
  const bytes = new Uint8Array(16);
  let time = now;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes.set(random(10), 6);
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const uuidV7Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isUuidV7(value: string): boolean {
  return uuidV7Pattern.test(value);
}
