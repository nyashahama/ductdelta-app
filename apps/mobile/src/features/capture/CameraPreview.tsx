import { CameraView } from 'expo-camera';
import { StyleSheet } from 'react-native';

export type PhotoCamera = {
  takePictureAsync(options: { quality: number; exif: false }): Promise<{ uri: string; width: number; height: number }>;
};

export type CameraPreviewProps = {
  ref: (view: PhotoCamera | null) => void;
  enableTorch: boolean;
  onCameraReady: () => void;
  onMountError: () => void;
};

export function CameraPreview(props: CameraPreviewProps) {
  return <CameraView {...props} style={StyleSheet.absoluteFill} facing="back" animateShutter={false} />;
}
