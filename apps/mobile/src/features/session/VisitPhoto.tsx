import { createContext, useContext, useState, type ReactNode } from 'react';

import { PhotoModal, PhotoViewer } from '@/features/capture/PhotoViewer';
import { Button, Sheet } from '@/ui';

type Photo = { eventId: string; kind: 'fault' | 'visit' | 'step'; count?: number };
const titles = { fault: 'Fault photo', visit: 'Visit photo', step: 'Step photo' };

const ShowPhoto = createContext<((photo: Photo) => void) | null>(null);

export function VisitPhoto({ eventId, kind, count = 1 }: Photo) {
  const show = useContext(ShowPhoto);
  if (!show) throw new Error('VisitPhoto must be inside VisitGallery');
  return (
    <Button label={`View ${kind} photo${count > 1 ? 's' : ''}`} icon="image-outline" variant="secondary"
      onPress={() => show({ eventId, kind, count })} />
  );
}

/** Use one modal for the entire log, including its photo detail. Closing
 * a photo restores the existing scroll position and expanded steps. */
export function VisitGallery({ sessionId, log, children }: {
  sessionId: string;
  log?: { visible: boolean; onClose: () => void; subtitle: string };
  children: ReactNode;
}) {
  const [photo, setPhoto] = useState<Photo | null>(null);
  const close = () => setPhoto(null);
  const content = <ShowPhoto.Provider value={setPhoto}>{children}</ShowPhoto.Provider>;
  const detail = photo ? (
    <PhotoViewer entry={{ sessionId, eventId: photo.eventId }} title={titles[photo.kind]} count={photo.count} close={close} />
  ) : null;
  if (log) {
    return (
      <Sheet {...log} title="Visit log" detail={detail ? { content: detail, onClose: close } : undefined}>
        {content}
      </Sheet>
    );
  }
  return (
    <>
      {content}
      {detail ? <PhotoModal close={close}>{detail}</PhotoModal> : null}
    </>
  );
}
