import type { ReactNode } from 'react';

import { AppModal } from '@/ui/AppModal';

type Props = {
  visible?: boolean;
  onClose: () => void;
  children: ReactNode;
};

/** WebKit can leave a live stream without frames if its video starts off screen.
 * Release the camera immediately on close, even during the native exit animation. */
export function CameraModal({ visible = true, onClose, children }: Props) {
  return (
    <AppModal visible={visible} animationType="slide"
      presentationStyle="fullScreen" onRequestClose={onClose} statusBarTranslucent>
      {visible ? children : null}
    </AppModal>
  );
}
