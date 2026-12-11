/**
 * Web has no OS keystore. The web build exists for local verification only
 * (design/17-mobile.md §8), so it keeps credentials in localStorage, as the
 * Expo Router authentication guide does for web.
 */
export const credentialStore = {
  get: async (key: string) => globalThis.localStorage?.getItem(key) ?? null,
  set: async (key: string, value: string) => globalThis.localStorage?.setItem(key, value),
  remove: async (key: string) => globalThis.localStorage?.removeItem(key),
};
