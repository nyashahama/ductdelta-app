/**
 * Sunlight-readable design tokens (design/17-mobile.md §6). Text pairs keep at
 * least 7:1 contrast; tokens.test.ts enforces it. The green matches the web
 * workspace so the field app and the office screens read as one product.
 */
import { Platform, type TextStyle } from 'react-native';

export const palette = {
  white: '#FFFFFF',
  ink: '#14201A',
  ink2: '#34453B',
  ink3: '#3F5147',
  green900: '#0E2A1F',
  green800: '#173B2D',
  green700: '#214939',
  green600: '#2D5E49',
  green200: '#C5DECF',
  green100: '#E0EEE5',
  green50: '#F2F8F4',
  mist: '#F3F6F4',
  line: '#D3DDD7',
  lineStrong: '#6B7F74',
} as const;

export const color = {
  bg: { canvas: palette.white, surface: palette.mist, sunken: '#E9EFEB', raised: palette.white },
  text: { primary: palette.ink, secondary: palette.ink2, muted: palette.ink3, inverse: palette.white, link: palette.green700 },
  action: { primary: palette.green700, primaryPressed: palette.green800, onPrimary: palette.white, secondaryBg: palette.green100, onSecondary: palette.green900 },
  border: { subtle: palette.line, strong: palette.lineStrong, focus: palette.green700 },
  safety: { bg: '#FFF3CD', border: '#B45309', text: '#451A03' },
  danger: { bg: '#FEE2E2', border: '#B91C1C', text: '#7F1D1D', solid: '#9F1D17' },
  unverified: { bg: '#FEF3C7', border: '#D97706', text: '#78350F' },
  verified: { bg: '#DCFCE7', border: '#15803D', text: '#14532D' },
  info: { bg: palette.green50, border: palette.green200, text: palette.green900 },
  offline: { bg: '#13201A', text: '#F8FAFC' },
  overlay: 'rgba(10, 20, 15, 0.45)',
} as const;

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32, huge: 48 } as const;

export const radius = { sm: 8, button: 12, card: 14, sheet: 24, pill: 999 } as const;

export const touch = { min: 48, primary: 56, key: 64, shutter: 76 } as const;

/** Fixed chrome stops growing at 1.5× so controls stay usable at large text sizes. */
export const chromeScale = 1.5;

const family = Platform.select({ ios: 'System', android: 'sans-serif', default: undefined });
const tabular: TextStyle['fontVariant'] = ['tabular-nums'];

export const type = {
  display: { fontFamily: family, fontSize: 36, lineHeight: 42, fontWeight: '700', letterSpacing: -1.3 },
  title1: { fontFamily: family, fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -0.7 },
  title2: { fontFamily: family, fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -0.2 },
  title3: { fontFamily: family, fontSize: 20, lineHeight: 25, fontWeight: '700' },
  headline: { fontFamily: family, fontSize: 17, lineHeight: 22, fontWeight: '700' },
  body: { fontFamily: family, fontSize: 17, lineHeight: 24, fontWeight: '400' },
  bodyStrong: { fontFamily: family, fontSize: 17, lineHeight: 24, fontWeight: '600' },
  callout: { fontFamily: family, fontSize: 16, lineHeight: 22, fontWeight: '400' },
  subhead: { fontFamily: family, fontSize: 15, lineHeight: 20, fontWeight: '500' },
  footnote: { fontFamily: family, fontSize: 13, lineHeight: 18, fontWeight: '500' },
  kicker: { fontFamily: family, fontSize: 13, lineHeight: 16, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
  reading: { fontFamily: family, fontSize: 28, lineHeight: 34, fontWeight: '700', fontVariant: tabular },
  display2: { fontFamily: family, fontSize: 56, lineHeight: 64, fontWeight: '700', letterSpacing: -1, fontVariant: tabular },
} satisfies Record<string, TextStyle>;

export type TypeVariant = keyof typeof type;

export const shadow = {
  raised: Platform.select({
    web: { boxShadow: '0 6px 20px rgba(16, 36, 26, 0.12), 0 1px 3px rgba(16, 36, 26, 0.08)' },
    default: { shadowColor: '#10241A', shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  }),
  bar: Platform.select({
    web: { boxShadow: '0 -4px 16px rgba(16, 36, 26, 0.08)' },
    default: { shadowColor: '#10241A', shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: -4 }, elevation: 8 },
  }),
} as const;

/** WCAG 2.x relative luminance of a #RRGGBB colour. */
export function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
