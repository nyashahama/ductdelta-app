import type { SQLiteStorage } from 'expo-sqlite/kv-store';

type PreviousStore = Pick<SQLiteStorage, 'getAllKeysAsync' | 'removeItemAsync'>;
type SiteStorage = Pick<Storage, 'length' | 'key' | 'setItem' | 'removeItem'>;
const prefix = 'dd.removal:';

/** A browser can open SQLite asynchronously without being able to block
 * on its worker. Save only the removal marker before the tab can close. */
export function browserRemovals(previous: PreviousStore, open: () => SiteStorage = () => globalThis.localStorage) {
  return {
    async getAllKeysAsync(): Promise<string[]> {
      const site = open();
      // On upgrade, keep each old marker until its replacement is durable.
      for (const key of await previous.getAllKeysAsync()) {
        site.setItem(prefix + key, '1');
        await previous.removeItemAsync(key);
      }
      const keys: string[] = [];
      for (let i = 0; i < site.length; i++) {
        const key = site.key(i);
        if (key?.startsWith(prefix)) keys.push(key.slice(prefix.length));
      }
      return keys;
    },
    setItemSync(key: string, value: string) { open().setItem(prefix + key, value); },
    removeItemSync(key: string) { open().removeItem(prefix + key); },
  };
}
