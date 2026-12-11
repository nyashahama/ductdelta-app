/**
 * Credentials live only in the OS keystore (design/17-mobile.md §2): never in
 * SQLite or AsyncStorage. THIS_DEVICE_ONLY keeps the token out of backups.
 */
import * as SecureStore from 'expo-secure-store';

const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export const credentialStore = {
  get: (key: string) => SecureStore.getItemAsync(key, options),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value, options),
  remove: (key: string) => SecureStore.deleteItemAsync(key, options),
};
