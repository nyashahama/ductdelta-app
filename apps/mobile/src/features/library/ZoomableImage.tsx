import { Image, type ImageSource } from 'expo-image';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';

import { captureText, libraryText } from '@/messages';
import { color, IconButton, Loading, radius, shadow, space } from '@/ui';

import { fitPage, limitPan, zoomOffset } from './fitPage';

const minScale = 1;
const maxScale = 5;

function clamp(value: number, low: number, high: number): number {
  'worklet';
  return Math.min(high, Math.max(low, value));
}

/**
 * A manual page or equipment photo you can pinch, drag and double-tap to zoom. Buttons do the
 * same for gloved hands and screen readers.
 */
export function ZoomableImage({ source, label, expanded = false, photo = false, onError, onLoad }: {
  source: ImageSource;
  label: string;
  expanded?: boolean;
  photo?: boolean;
  onError: () => void;
  onLoad?: () => void;
}) {
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const start = useSharedValue({ scale: 1, x: 0, y: 0, focusX: 0, focusY: 0 });
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [ratio, setRatio] = useState<number | null>(null);
  const paper = ratio ? fitPage(frame, ratio, space.md) : null;
  const { width, height } = frame;
  const sheetWidth = paper?.width ?? 0;
  const sheetHeight = paper?.height ?? 0;
  const reading = expanded && !photo && sheetWidth > 0;
  const initial = reading ? Math.min(maxScale, width / sheetWidth) : minScale;

  useEffect(() => {
    // Open a manual at the top of the page. Photos and Fit always show every edge.
    scale.set(initial);
    x.set(0);
    y.set(Math.max(0, (sheetHeight * initial - height) / 2));
  }, [height, initial, scale, sheetHeight, width, x, y]);

  function zoomTo(next: number, focusX = 0, focusY = 0) {
    'worklet';
    const target = clamp(next, minScale, maxScale);
    const dx = zoomOffset(x.get(), scale.get(), target, focusX, focusX);
    const dy = zoomOffset(y.get(), scale.get(), target, focusY, focusY);
    const timing = { duration: 210 };
    scale.set(withTiming(target, timing));
    x.set(withTiming(limitPan(dx, sheetWidth, width, target), timing));
    y.set(withTiming(limitPan(dy, sheetHeight, height, target), timing));
  }

  const pinch = usePinchGesture({
    onActivate: (event) => {
      'worklet';
      start.set({
        scale: scale.get(), x: x.get(), y: y.get(),
        focusX: event.focalX - width / 2, focusY: event.focalY - height / 2,
      });
    },
    onUpdate: (event) => {
      'worklet';
      const previous = start.get();
      const target = clamp(previous.scale * event.scale, minScale, maxScale);
      const dx = zoomOffset(previous.x, previous.scale, target, previous.focusX, event.focalX - width / 2);
      const dy = zoomOffset(previous.y, previous.scale, target, previous.focusY, event.focalY - height / 2);
      scale.set(target);
      x.set(limitPan(dx, sheetWidth, width, target));
      y.set(limitPan(dy, sheetHeight, height, target));
    },
  });
  const canPan = useDerivedValue(() => scale.get() > 1);
  const pan = usePanGesture({
    enabled: canPan,
    onUpdate: (event) => {
      'worklet';
      if (event.numberOfPointers !== 1) return;
      x.set(limitPan(x.get() + event.changeX, sheetWidth, width, scale.get()));
      y.set(limitPan(y.get() + event.changeY, sheetHeight, height, scale.get()));
    },
  });
  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: (event) => {
      'worklet';
      const target = scale.get() > initial + 0.1 ? minScale : Math.max(2.5, initial * 1.6);
      zoomTo(target, event.x - width / 2, event.y - height / 2);
    },
  });
  const gesture = useSimultaneousGestures(pinch, pan, doubleTap);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: scale.get() }] }));

  return (
    <View style={styles.frame}>
      <GestureDetector gesture={gesture}>
        <View
          style={styles.viewport}
          onLayout={({ nativeEvent: { layout } }) => setFrame({ width: layout.width, height: layout.height })}
        >
          <Animated.View style={[styles.paper, paper ?? StyleSheet.absoluteFill, style]}>
            <Image
              source={source}
              cachePolicy={photo ? 'none' : undefined}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
              allowDownscaling={false}
              accessibilityLabel={label}
              transition={150}
              onError={onError}
              onLoad={({ source: loaded }) => {
                if (loaded.width <= 0 || loaded.height <= 0) return onError();
                setRatio(loaded.width / loaded.height);
                onLoad?.();
              }}
            />
          </Animated.View>
          {!ratio ? (
            <View style={styles.loading}><Loading label={photo ? captureText.openingPhoto : libraryText.openingPage} /></View>
          ) : null}
        </View>
      </GestureDetector>
      {expanded && ratio ? (
        <View style={styles.controls}>
          <IconButton icon="magnify-minus-outline" label={libraryText.zoomOut} tone="filled" onPress={() => zoomTo(scale.get() / 1.6)} />
          <IconButton icon="fit-to-screen-outline" label={photo ? libraryText.fitPhoto : libraryText.fitPage} tone="filled" onPress={() => zoomTo(1)} />
          <IconButton icon="magnify-plus-outline" label={libraryText.zoomIn} tone="filled"
            onPress={() => zoomTo(scale.get() * 1.6, photo ? 0 : -width / 2, photo ? 0 : -height / 2)} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden', backgroundColor: color.bg.sunken, borderRadius: radius.card },
  viewport: { flex: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  paper: { backgroundColor: color.bg.canvas, borderRadius: 4, ...shadow.raised },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bg.sunken },
  controls: {
    alignSelf: 'center',
    marginVertical: space.xs,
    flexDirection: 'row',
    gap: space.xs,
    backgroundColor: color.bg.canvas,
    borderRadius: radius.pill,
    padding: space.xs,
    ...shadow.raised,
  },
});
