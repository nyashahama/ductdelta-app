import { Text as NativeText, type TextProps as NativeTextProps } from 'react-native';

import { chromeScale, color, type, type TypeVariant } from './tokens';

export type Tone = 'primary' | 'secondary' | 'muted' | 'inverse' | 'link' | 'danger' | 'safety' | 'verified' | 'unverified' | 'action';

const tones: Record<Tone, string> = {
  primary: color.text.primary,
  secondary: color.text.secondary,
  muted: color.text.muted,
  inverse: color.text.inverse,
  link: color.text.link,
  danger: color.danger.text,
  safety: color.safety.text,
  verified: color.verified.text,
  unverified: color.unverified.text,
  action: color.action.primary,
};

export type TextProps = NativeTextProps & {
  variant?: TypeVariant;
  tone?: Tone;
  /** Fixed chrome (buttons, tabs, chips) caps OS text scaling at 1.5×. */
  chrome?: boolean;
  align?: 'left' | 'center' | 'right';
};

export function Text({ variant = 'body', tone = 'primary', chrome, align, style, ...rest }: TextProps) {
  return (
    <NativeText
      maxFontSizeMultiplier={chrome ? chromeScale : undefined}
      style={[type[variant], { color: tones[tone] }, align ? { textAlign: align } : null, style]}
      {...rest}
    />
  );
}
