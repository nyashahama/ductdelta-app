import { Image } from 'expo-image';
import { useState, type ReactNode } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';

import type { CapturedPhoto } from '@/features/capture/photo';
import { PhotoModal, PhotoViewer } from '@/features/capture/PhotoViewer';
import { captureText, commonText } from '@/messages';
import { color, Icon, PressableScale, space, Text, touch } from '@/ui';

/** Tapping a thumbnail must never remove the photo, even with gloves on. */
export function FaultPhotos({ photos, disabled, remove, children }: {
  children?: ReactNode;
  photos: CapturedPhoto[];
  disabled: boolean;
  remove?: (photo: CapturedPhoto) => void;
}) {
  // The confirmed visit can remove an entry from the unsent list while
  // a different photo is enlarged. Keep this review in its original order.
  const [preview, setPreview] = useState<{ entries: CapturedPhoto[]; initial: number } | null>(null);
  const close = () => setPreview(null);
  const tiles = photos.map((photo, index) => {
    const position = photos.length > 1 ? ' ' + commonText.position(index + 1, photos.length) : '';
    return (
      <View key={photo.localRef} style={styles.item}>
        <PressableScale style={styles.preview} accessibilityRole="button" disabled={disabled}
          accessibilityLabel={captureText.viewPhoto('fault', 1) + position}
          onPress={() => { Keyboard.dismiss(); setPreview({ entries: photos, initial: index }); }}>
          <Image cachePolicy="none" source={{ uri: photo.previewUri }} style={StyleSheet.absoluteFill}
            contentFit="cover" accessible={false} accessibilityLabel="" />
          <View style={styles.zoom}>
            <Icon name="magnify-plus-outline" size={20} tint={color.text.inverse} />
          </View>
        </PressableScale>
        {remove && (
          <PressableScale style={styles.remove} accessibilityRole="button" disabled={disabled}
            accessibilityLabel={captureText.removePhoto + position} onPress={() => remove(photo)}>
            <Text variant="footnote" tone={disabled ? 'muted' : 'link'} chrome>{captureText.remove}</Text>
          </PressableScale>
        )}
      </View>
    );
  });
  return (
    <>
      {tiles.length > 0 || children ? <View style={styles.photos}>{tiles}{children}</View> : null}
      {preview && (
        <PhotoModal close={close}>
          <PhotoViewer title={captureText.faultPhoto} {...preview} close={close} />
        </PhotoModal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, alignItems: 'center' },
  item: { width: 96 },
  preview: { height: 96, backgroundColor: color.bg.sunken, borderRadius: 14, overflow: 'hidden' },
  zoom: { position: 'absolute', bottom: space.xs, right: space.xs, padding: space.xs, backgroundColor: color.offline.bg, borderRadius: 14 },
  remove: { minHeight: touch.min, alignItems: 'center', justifyContent: 'center' },
});
