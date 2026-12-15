import Constants from 'expo-constants';
import { Platform } from 'react-native';

/** Semver sent as X-App-Version; the server answers 426 below its minimum. */
export const appVersion = Constants.expoConfig?.version ?? '0.0.0';

// Use the same origin for requests, restored credentials and the SQLite
// owner. A build with a differently cased host or an explicit default port
// should reopen the technician's existing work.
function phoneOrigin(): string {
  const address = process.env.EXPO_PUBLIC_API_URL;
  if (!address || !/^https?:\/\/[^\s\\/?#]+\/?$/i.test(address)) return '';
  try {
    const url = new URL(address);
    return url.username || url.password ? '' : url.origin;
  } catch {
    return '';
  }
}

// Browser credentials and storage are already bound to the page's origin.
export const apiBaseUrl = Platform.OS === 'web' ? '' : phoneOrigin();
export const apiConfigured = apiBaseUrl !== '' || Platform.OS === 'web';

/** Voice capture produces AAC (.m4a) on phones; browsers record WebM, which the API does not accept. */
export const voiceSupported = Platform.OS === 'ios' || Platform.OS === 'android';

/** Store listing opened by the update screen (EXPO_PUBLIC_UPDATE_URL); none until the app is published. */
export const updateUrl = process.env.EXPO_PUBLIC_UPDATE_URL ?? '';
