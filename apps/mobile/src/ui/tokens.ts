/** Studio colour and type scales. See design/17-mobile.md for contrast targets. */
import { Platform, type TextStyle } from 'react-native';

export const palette = {
  white: '#FFFFFF',
  ink: '#101318',
  ink2: '#404957',
  ink3: '#404957',
  blue900: '#121929',
  blue800: '#112F9B',
  blue700: '#193FCD',
  aqua: '#91F5D0',
  orange: '#FF6B29',
  blue200: '#C6D0E2',
  blue100: '#E7EEFF',
  blue50: '#F0F3FE',
  mist: '#F5F6F8',
  line: '#DDE0E5',
  lineStrong: '#707A8B',
} as const;

export const color = {
  bg: { canvas: palette.white, surface: palette.mist, sunken: '#E9ECF0', raised: palette.white },
  text: { primary: palette.ink, secondary: palette.ink2, muted: palette.ink3, inverse: palette.white, link: palette.blue700 },
  action: { primary: palette.blue700, primaryPressed: palette.blue800, onPrimary: palette.white, secondaryBg: palette.blue100, onSecondary: '#173CC9' },
  border: { subtle: palette.line, strong: palette.lineStrong, focus: palette.blue700 },
  safety: { bg: '#FFF3CD', border: '#B45309', text: '#451A03' },
  danger: { bg: '#FFE8E6', border: '#B91C1C', text: '#961D21', solid: '#961D21' },
  unverified: { bg: '#FEF3C7', border: '#D97706', text: '#78350F' },
  verified: { bg: '#D6F6E7', border: '#15803D', text: '#00533C' },
  info: { bg: palette.blue50, border: palette.blue200, text: palette.blue900 },
  offline: { bg: '#121929', text: '#FFFFFF' },
  overlay: 'rgba(10, 20, 15, 0.45)',
  photoShade: '#121929BD',
} as const;

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32, huge: 48 } as const;

export const radius = { sm: 8, button: 16, card: 20, sheet: 24, pill: 999 } as const;

export const touch = { min: 48, primary: 60, key: 64, shutter: 76 } as const;

/** Fixed chrome stops growing at 1.5× so controls stay usable at large text sizes. */
export const chromeScale = 1.5;

function face(fontSize: number, lineHeight: number, weight: 400 | 500 | 600, letterSpacing: number) {
  return { fontFamily: 'Geist-' + weight, fontSize, lineHeight, letterSpacing };
}

export const type = {
  hero: face(44, 48, 600, -2.2),
  display: face(36, 40, 600, -1.65),
  title1: face(30, 34, 600, -1.25),
  title2: face(24, 29, 600, -0.95),
  title3: face(20, 25, 600, -0.6),
  headline: face(17, 22, 600, -0.36),
  body: face(17, 24, 400, -0.32),
  bodyStrong: face(17, 22, 600, -0.36),
  callout: face(16, 22, 400, -0.25),
  subhead: face(15, 20, 400, -0.2),
  smallStrong: face(15, 20, 600, -0.19),
  footnote: face(13, 17, 500, -0.1),
  kicker: { fontFamily: 'GeistMono-500', fontSize: 12, lineHeight: 16, letterSpacing: 0.55, textTransform: 'uppercase' },
  reading: { ...face(30, 34, 500, -1), fontVariant: ['tabular-nums'] },
  display2: { ...face(56, 64, 600, -2.8), fontVariant: ['tabular-nums'] },
} satisfies Record<string, TextStyle>;

export type TypeVariant = keyof typeof type;

export const shadow = {
  raised: Platform.select({
    web: { boxShadow: '0 6px 20px rgba(18, 25, 41, 0.12), 0 1px 3px rgba(18, 25, 41, 0.08)' },
    default: { shadowColor: '#121929', shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  }),
  bar: Platform.select({
    web: { boxShadow: '0 -4px 16px rgba(18, 25, 41, 0.08)' },
    default: { shadowColor: '#121929', shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: -4 }, elevation: 8 },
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
