import { Modal, Platform, type ModalProps } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

/** The web modal owns focus and Escape only after its animation finishes.
 * Make it active from the first visible frame and release it on close. */
export function AppModal({ animationType, ...props }: ModalProps) {
  const reduced = useReducedMotion();
  return <Modal {...props} animationType={Platform.OS === 'web' || reduced ? 'none' : animationType} />;
}
