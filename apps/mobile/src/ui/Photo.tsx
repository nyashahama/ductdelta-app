import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon } from './Icon';
import { color } from './tokens';

// Anchor the fade to the caption. A percentage of the photo height can
// leave wrapped headings over the brightest part of the picture.
export const captionShade: ViewStyle = {
  position: 'absolute', left: -32, right: -32, top: -64, bottom: -56,
  backgroundImage: `linear-gradient(to bottom, rgba(18,25,41,0), ${color.photoShade} 64px, ${color.offline.bg})`,
};

// The Studio source artwork has four equal 3:2 panels. Keep the crop centred
// on one panel even when the phone rotates or a card changes height.
const offsets = { unit: [0, 0], filter: [1, 0], site: [1, 1] } as const;
const symbols = { unit: 'air-conditioner', filter: 'air-filter', site: 'office-building-outline' } as const;

export function Photo({ kind, style, backdrop = false, onUnavailable }: {
  kind: keyof typeof offsets;
  style: StyleProp<ViewStyle>;
  backdrop?: boolean;
  onUnavailable?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [column, row] = offsets[kind];
  const width = Math.max(box.width, box.height * 1.5) * 1.015;
  const height = width / 1.5;
  return (
    <View pointerEvents="none" style={[{ backgroundColor: backdrop ? color.offline.bg : color.bg.sunken }, style, { overflow: 'hidden' }]}
      onLayout={({ nativeEvent: { layout } }) => setBox({ width: layout.width, height: layout.height })}>
      {failed && !backdrop ? (
        <View testID="studio-fallback" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
          <Icon name={symbols[kind]} size={Math.min(box.width, box.height) < 100 ? 24 : 44} tint={color.action.primary} />
        </View>
      ) : null}
      {!failed && width > 0 ? <Image onError={onUnavailable ?? (() => setFailed(true))}
        source={require('../../assets/studio.png')} accessible={false} accessibilityLabel=""
        style={{ position: 'absolute', width: width * 2, height: height * 2,
          left: (box.width - width) / 2 - column * width,
          top: (box.height - height) / 2 - row * height }} /> : null}
    </View>
  );
}
