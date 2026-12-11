import type { ReactNode } from 'react';
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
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
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - depth) * pressed.value }],
    opacity: 1 - 0.08 * pressed.value,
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
