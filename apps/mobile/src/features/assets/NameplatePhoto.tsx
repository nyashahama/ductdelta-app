import { Image } from 'expo-image';
import { useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { ZoomableImage } from '@/features/library/ZoomableImage';
import { assetText, commonText } from '@/messages';
import { Banner, Button, color, Icon, PressableScale, Screen, space } from '@/ui';
import { AppModal } from '@/ui/AppModal';
import { TopBar } from '@/ui/TopBar';

/** Keep typed corrections in the form while checking them against the original label. */
export function NameplatePhoto({ uri, onEnlarge, closeLabel }: { uri: string; onEnlarge?: () => void; closeLabel?: string }) {
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const close = () => setExpanded(false);
  if (failed) {
    return <Banner tone="unverified">{assetText.imageFailed}</Banner>;
  }
  return (
    <>
      <PressableScale style={styles.preview} accessibilityRole="button" accessibilityLabel={assetText.enlargeNameplate}
        onPress={() => { Keyboard.dismiss(); if (onEnlarge) onEnlarge(); else setExpanded(true); }}>
        <Image cachePolicy="none" source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain"
          onError={() => setFailed(true)} accessible={false} accessibilityLabel="" />
        <View style={styles.zoom}><Icon name="magnify-plus-outline" size={22} tint={color.text.inverse} /></View>
      </PressableScale>
      {expanded &&
        <AppModal visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
          <NameplateDetail uri={uri} close={close} closeLabel={closeLabel} onError={() => setFailed(true)} />
        </AppModal>}
    </>
  );
}

export function NameplateDetail({ uri, close, onError, closeLabel = assetText.backEquipment }: {
  uri: string; close: () => void; onError: () => void; closeLabel?: string;
}) {
  return (
    <GestureHandlerRootView style={styles.viewer}>
      <TopBar title={commonText.nameplatePhoto} onBack={close} />
      <Screen scroll={false} topInset={false} contentStyle={styles.content}
        footer={<Button label={closeLabel} size="large" block onPress={close} />}>
        <ZoomableImage source={{ uri }} label={commonText.nameplatePhoto} photo expanded onError={onError} />
      </Screen>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  preview: { backgroundColor: color.offline.bg, height: 156, borderRadius: 16, overflow: 'hidden' },
  zoom: { position: 'absolute', bottom: 8, right: 8, backgroundColor: color.offline.bg, padding: 7, borderRadius: 18 },
  viewer: { flex: 1, backgroundColor: color.bg.canvas },
  content: { flex: 1, paddingHorizontal: space.md, paddingVertical: 0 },
});
