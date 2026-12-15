import type { ReactNode } from 'react';
import { Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export type PressableScaleProps = Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  /** How far the control sinks while pressed. */
  depth?: number;
};

/** A pressable that sinks slightly under the finger, like a physical key. */
export function PressableScale({ style, children, depth = 0.97, onPressIn, onPressOut, disabled, ...rest }: PressableScaleProps) {
  const reduceMotion = useReducedMotion();
  const pressed = useSharedValue(0);
  // An animated opacity overrides the static style even at rest.
  const restingOpacity = disabled ? StyleSheet.flatten(style)?.opacity : undefined;
  const opacity = typeof restingOpacity === 'number' ? restingOpacity : 1;
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: disabled ? 1 : 1 - (1 - depth) * pressed.value }],
    opacity: disabled ? opacity : 1 - 0.08 * pressed.value,
  }));
  return (
    <AnimatedPressable
      disabled={disabled}
      onPressIn={(e) => {
        pressed.set(reduceMotion ? 1 : withTiming(1, { duration: 90 }));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        pressed.set(reduceMotion ? 0 : withSpring(0, { damping: 18, stiffness: 320 }));
        onPressOut?.(e);
      }}
      style={[style, animated]}
      {...rest}
    >
      {children}
    </AnimatedPressable>
  );
}
