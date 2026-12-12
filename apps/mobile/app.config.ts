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
  if (process.env.DUCTDELTA_RELEASE === '1' || process.env.EAS_BUILD_PROFILE === 'production') {
    const { EXPO_PUBLIC_API_URL: api, EXPO_PUBLIC_UPDATE_URL: store, EXPO_PUBLIC_PREVIEW_EMAIL: preview } = process.env;
    if (preview) {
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
