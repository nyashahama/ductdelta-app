import { createContext, useContext, useState, type ReactNode } from 'react';

import { PhotoModal, PhotoViewer } from '@/features/capture/PhotoViewer';
import { captureText, commonText } from '@/messages';
import { Button, Sheet } from '@/ui';

type Photo = {
  eventId: string;
  kind: 'fault' | 'visit' | 'step';
  count?: number;
  series?: { ids: readonly string[]; index: number };
};
const titles = { fault: captureText.faultPhoto, visit: captureText.visitPhoto, step: captureText.stepPhoto };

const ShowPhoto = createContext<((photo: Photo) => void) | null>(null);

export function VisitPhoto(photo: Photo) {
  const { kind, count = 1, series } = photo;
  const show = useContext(ShowPhoto);
  if (!show) throw new Error('VisitPhoto must be inside VisitGallery');
  const position = series ? ' ' + commonText.position(series.index + 1, series.ids.length) : '';
  return (
    <Button label={captureText.viewPhoto(kind, count) + position} icon="image-outline" variant="secondary"
      onPress={() => show(photo)} />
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
  // A fault has several photos on one event. Each visit photo has its
  // own event. Keep the selection at open time as more events arrive.
  const detail = photo ? (
    <PhotoViewer title={titles[photo.kind]} close={close} initial={photo.series?.index}
      entries={photo.series
        ? photo.series.ids.map(eventId => ({ sessionId, eventId, photo: 1 }))
        : Array.from({ length: photo.count ?? 1 }, (_, i) => ({ sessionId, eventId: photo.eventId, photo: i + 1 }))} />
  ) : null;
  if (log) {
    return (
      <Sheet {...log} title={commonText.visitLog} detail={detail ? { content: detail, onClose: close } : undefined}>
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
