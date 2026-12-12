import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Image, type ImageSource } from 'expo-image';
import { useState, type ComponentProps } from 'react';

import { color } from './tokens';

export type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

const artwork: Partial<Record<IconName, ImageSource>> = {
  'layers': require('../../assets/icons/layers-2.svg'),
  'chevron-down': require('../../assets/icons/chevron-down.svg'),
  'map-marker-outline': require('../../assets/icons/map-pin.svg'),
  'pencil-outline': require('../../assets/icons/pencil.svg'),
  'arrow-right': require('../../assets/icons/arrow-right.svg'),
  'history': require('../../assets/icons/history.svg'),
  'chevron-right': require('../../assets/icons/chevron-right.svg'),
  'check-all': require('../../assets/icons/check-check.svg'),
  'book-open-outline': require('../../assets/icons/book-open.svg'),
  'account-outline': require('../../assets/icons/user-round.svg'),
  'plus': require('../../assets/icons/plus.svg'),
  'cloud-outline': require('../../assets/icons/cloud.svg'),
  'check': require('../../assets/icons/check.svg'),
  'arrow-top-right': require('../../assets/icons/arrow-up-right.svg'),
  'office-building-outline': require('../../assets/icons/building-2.svg'),
  'wifi-off': require('../../assets/icons/wifi-off.svg'),
};

export function Icon({ name, size = 24, tint = color.text.primary }: { name: IconName; size?: number; tint?: string }) {
  // The web build may mount a new control after connectivity was lost.
  // Its matching glyph is already loaded with the app.
  const [failed, setFailed] = useState<IconName | null>(null);
  const source = artwork[name];
  if (source && failed !== name) return <Image source={source} onError={() => setFailed(name)} accessible={false} accessibilityLabel="" tintColor={tint} style={{ width: size, height: size }} />;
  return <MaterialCommunityIcons name={name} size={size} color={tint} accessible={false} importantForAccessibility="no" />;
}

export const iconFont = MaterialCommunityIcons.font;
