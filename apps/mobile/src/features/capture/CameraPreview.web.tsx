import { useEffect, useImperativeHandle, useRef } from 'react';

import type { CameraPreviewProps } from './CameraPreview';

function hasFrame(video: HTMLVideoElement) {
  return video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0;
}

function stop(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/** Own the browser stream for this preview. getUserMedia can resolve after
 * the technician has already closed the camera or switched to a new one. */
export function CameraPreview({ ref, onCameraReady, onMountError }: CameraPreviewProps) {
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let closed = false;
    let active: MediaStream | undefined;

    const release = () => {
      closed = true;
      if (active) {
        for (const track of active.getVideoTracks()) track.removeEventListener('ended', failed);
        stop(active);
        active = undefined;
      }
      element.removeEventListener('error', failed);
      element.srcObject = null;
    };
    function failed() {
      if (closed) return;
      release();
      onMountError();
    }
    const open = async () => {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 2048 } },
        audio: false,
      });
      if (closed) {
        stop(stream);
        return;
      }
      active = stream;
      for (const track of stream.getVideoTracks()) track.addEventListener('ended', failed, { once: true });
      element.srcObject = stream;
      await element.play();
    };

    element.addEventListener('error', failed);
    const frame = requestAnimationFrame(() => { void open().catch(failed); });
    return () => {
      cancelAnimationFrame(frame);
      release();
    };
  }, [onMountError]);

  useImperativeHandle(ref, () => ({
    async takePictureAsync({ quality }) {
      const current = video.current;
      if (!current || !hasFrame(current)) throw new Error('Camera is not ready.');
      const canvas = document.createElement('canvas');
      canvas.width = current.videoWidth;
      canvas.height = current.videoHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Cannot capture this frame.');
      context.drawImage(current, 0, 0);
      return { uri: canvas.toDataURL('image/jpeg', quality), width: canvas.width, height: canvas.height };
    },
  }), []);

  function ready() {
    if (video.current && hasFrame(video.current)) onCameraReady();
  }

  return (
    <video ref={video} playsInline muted autoPlay aria-hidden
      style={{ position: 'absolute', inset: 0, height: '100%', width: '100%', objectFit: 'contain' }}
      onLoadedData={ready} onCanPlay={ready} onPlaying={ready} />
  );
}
