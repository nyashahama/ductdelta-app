// jest-expo stubs native modules. Give expo-crypto real randomness so IDs made
// in the same millisecond stay unique, as they are on a device.
jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  getRandomValues: <T extends ArrayBufferView>(array: T): T => crypto.getRandomValues(array as never) as T,
  randomUUID: () => crypto.randomUUID(),
}));
