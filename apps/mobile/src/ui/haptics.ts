import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

const enabled = Platform.OS === 'ios' || Platform.OS === 'android';

function quietly(task: () => Promise<void>): void {
  if (enabled) {
    task().catch(() => undefined);
  }
}

/** Gloved hands miss visual cues; confirm the important moments by touch. */
export const haptics = {
  tap: () => quietly(() => Haptics.selectionAsync()),
  press: () => quietly(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  firm: () => quietly(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  success: () => quietly(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  warning: () => quietly(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  error: () => quietly(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
