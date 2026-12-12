import { useEffect, useRef } from 'react';

import { deleteUnusedCaptures } from '@/offline/captures';
import { useData } from '@/offline/DataProvider';

import type { CapturedPhoto } from './photo';

/** Retakes, removed previews and leaving the form release temporary copies.
 * The SQLite ownership check also covers a form dismissed during submission. */
export function useTemporaryPhotos(photos: CapturedPhoto[]) {
  const { store } = useData();
  const previous = useRef<string[]>([]);
  useEffect(() => {
    const uris = photos.map(photo => photo.localUri);
    const removed = previous.current.filter(uri => !uris.includes(uri));
    previous.current = uris;
    void deleteUnusedCaptures(store, removed);
  }, [photos, store]);
  useEffect(() => () => { void deleteUnusedCaptures(store, previous.current); }, [store]);
}
