import { URL } from 'node:url';
import type { ConfigContext } from 'expo/config';

function secureAddress(value: string | undefined, originOnly: boolean): boolean {
  if (!value || !/^https:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return false;
  if (originOnly && !/^https:\/\/[^/?#]+\/?$/i.test(value)) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, '');
    if (['localhost', '0.0.0.0', '[::1]'].includes(host) || /^127\.\d+\.\d+\.\d+$/.test(host)) return false;
    return !!host && !url.username && !url.password;
  } catch {
    return false;
  }
}

// EAS also resolves the config locally, before its server-side variables exist.
// Keep local Metro and the same-origin web test harness independent of a store build.
export default function appConfig({ config }: ConfigContext) {
  // This runs in Node before bundling. Read the current environment on
  // each resolution, including when a test resolves several build profiles.
  const env = process.env;
  if (env.DUCTDELTA_RELEASE === '1' || env.EAS_BUILD_PROFILE === 'production') {
    const api = env.EXPO_PUBLIC_API_URL;
    const store = env.EXPO_PUBLIC_UPDATE_URL;
    if (env.EXPO_PUBLIC_PREVIEW_EMAIL) {
      throw new Error('Remove EXPO_PUBLIC_PREVIEW_EMAIL before building a release.');
    }
    if (!secureAddress(api, true)) {
      throw new Error('Set EXPO_PUBLIC_API_URL to the HTTPS API origin without a path or credentials before building a release.');
    }
    if (store && !secureAddress(store, false)) {
      throw new Error('EXPO_PUBLIC_UPDATE_URL must be an HTTPS link to the store listing.');
    }
  }
  return config;
}
