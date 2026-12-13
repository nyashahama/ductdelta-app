import type { ReactNode } from 'react';
import { Modal, Platform } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

type Props = {
  visible?: boolean;
  onClose: () => void;
  children: ReactNode;
};

/** WebKit can leave a live stream without frames if its video starts off screen.
 * Release the camera immediately on close, even during the native exit animation. */
export function CameraModal({ visible = true, onClose, children }: Props) {
  const reduced = useReducedMotion();
  return (
    <Modal visible={visible} animationType={Platform.OS === 'web' || reduced ? 'none' : 'slide'}
      presentationStyle="fullScreen" onRequestClose={onClose} statusBarTranslucent>
      {visible ? children : null}
    </Modal>
  );
}
