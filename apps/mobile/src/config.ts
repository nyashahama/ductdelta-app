import Constants from 'expo-constants';
import { Platform } from 'react-native';

/** Semver sent as X-App-Version; the server answers 426 below its minimum. */
export const appVersion = Constants.expoConfig?.version ?? '0.0.0';

/**
 * API origin, inlined at build time from EXPO_PUBLIC_API_URL. The web build is
 * served from the API's origin, so it uses relative URLs.
 */
export const apiBaseUrl = Platform.OS === 'web' ? '' : (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/+$/, '');

export const apiConfigured = apiBaseUrl !== '' || Platform.OS === 'web';

/** Voice capture produces AAC (.m4a) on phones; browsers record WebM, which the API does not accept. */
export const voiceSupported = Platform.OS === 'ios' || Platform.OS === 'android';

/** Store listing opened by the update screen (EXPO_PUBLIC_UPDATE_URL); none until the app is published. */
export const updateUrl = process.env.EXPO_PUBLIC_UPDATE_URL ?? '';
