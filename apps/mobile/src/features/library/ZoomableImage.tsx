import { Image, type ImageSource } from 'expo-image';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { color, IconButton, Loading, radius, shadow, space } from '@/ui';

import { fitPage } from './fitPage';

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
  const startScale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const width = useSharedValue(0);
  const height = useSharedValue(0);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const paper = frame && ratio ? fitPage(frame, ratio, space.md) : null;

  useEffect(() => {
    const next = expanded && !photo ? 1.6 : minScale;
    scale.set(withTiming(next, { duration: 220 }));
    startScale.set(next);
    x.set(0);
    y.set(0);
    startX.set(0);
    startY.set(0);
  }, [expanded, photo, scale, startScale, startX, startY, x, y]);

  function bound(value: number, size: number, s: number): number {
    'worklet';
    const limit = (size * (s - 1)) / 2;
    return clamp(value, -limit, limit);
  }

  function zoomTo(next: number) {
    'worklet';
    const s = clamp(next, minScale, maxScale);
    scale.set(withTiming(s, { duration: 220 }));
    startScale.set(s);
    const nx = bound(x.get(), width.get(), s);
    const ny = bound(y.get(), height.get(), s);
    x.set(withTiming(nx, { duration: 220 }));
    y.set(withTiming(ny, { duration: 220 }));
    startX.set(nx);
    startY.set(ny);
  }

  const pinch = usePinchGesture({
    onUpdate: (event) => {
      'worklet';
      scale.set(clamp(startScale.get() * event.scale, minScale * 0.9, maxScale));
    },
    onDeactivate: () => {
      'worklet';
      zoomTo(scale.get());
    },
  });
  const pan = usePanGesture({
    onUpdate: (event) => {
      'worklet';
      if (scale.get() > 1) {
        x.set(bound(startX.get() + event.translationX, width.get(), scale.get()));
        y.set(bound(startY.get() + event.translationY, height.get(), scale.get()));
      }
    },
    onDeactivate: () => {
      'worklet';
      startX.set(x.get());
      startY.set(y.get());
    },
  });
  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: () => {
      'worklet';
      zoomTo(scale.get() > 1.2 ? 1 : 2.5);
    },
  });
  const gesture = useSimultaneousGestures(pinch, pan, doubleTap);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: scale.get() }] }));

  return (
    <View
      style={styles.frame}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        width.set(w);
        height.set(h);
        setFrame({ width: w, height: h });
      }}
    >
      <GestureDetector gesture={gesture}>
        <Animated.View style={[styles.stage, photo && styles.photo, style]}>
          {/* Sized to the page once it loads, like a sheet on a desk; the controls sit below it. */}
          <View style={[styles.paper, paper ?? styles.fill]}>
            <Image
              source={source}
              cachePolicy={photo ? 'none' : undefined}
              style={styles.fill}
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
          </View>
        </Animated.View>
      </GestureDetector>
      {photo && !ratio ? (
        <View style={styles.loading}><Loading label="Opening photo" /></View>
      ) : expanded ? (
        <View style={styles.controls}>
          <IconButton icon="magnify-minus-outline" label="Zoom out" tone="filled" onPress={() => zoomTo(scale.get() / 1.6)} />
          <IconButton icon="fit-to-screen-outline" label={photo ? 'Fit photo' : 'Fit page'} tone="filled" onPress={() => zoomTo(1)} />
          <IconButton icon="magnify-plus-outline" label="Zoom in" tone="filled" onPress={() => zoomTo(scale.get() * 1.6)} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden', backgroundColor: color.bg.sunken, borderRadius: radius.card },
  stage: { flex: 1, alignItems: 'center', paddingTop: space.md },
  photo: { justifyContent: 'center', paddingTop: 0 },
  paper: { backgroundColor: color.bg.canvas, borderRadius: 4, ...shadow.raised },
  fill: { flex: 1, alignSelf: 'stretch' },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bg.sunken },
  controls: {
    position: 'absolute',
    right: space.md,
    bottom: space.md,
    flexDirection: 'row',
    gap: space.xs,
    backgroundColor: color.bg.canvas,
    borderRadius: radius.pill,
    padding: space.xs,
    ...shadow.raised,
  },
});
