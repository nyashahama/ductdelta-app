import type { Page } from '@/api/schemas';

import { pageImageBudgetBytes, type Cache } from './cache';
import { deletePageImages, downloadPageImage, localPageImages } from './pageImages';

export type ManualDownload = 'saved' | 'partial' | 'full';

/** Save scans while the signed URLs are fresh. The text and fault codes
 * are already available, even when a scan needs another attempt. */
export async function savePageImages(cache: Cache, pages: Page[], signal: AbortSignal): Promise<ManualDownload> {
  const available = localPageImages();
  if (!available) return 'saved';
  const keep = new Set(pages.map(page => page.id));
  const missing = new Set(await cache.pagesWithoutImages([...keep], uri => available.has(uri)));
  // Older caches may already exceed the limit.
  deletePageImages(await cache.evictPageImages(pageImageBudgetBytes, keep));
  for (const page of pages) {
    if (signal.aborted) break;
    if (!missing.has(page.id) || !page.image_url) continue;
    const file = await downloadPageImage(page.image_url, signal).catch(() => null);
    if (!file) continue;
    try {
      const { state, remove } = await cache.setPageImage(page.id, file.uri, file.bytes, keep);
      deletePageImages(remove);
      if (state === 'full') return 'full';
      if (state === 'retired') return 'partial';
      missing.delete(page.id);
    } catch (error) {
      deletePageImages([file.uri]);
      throw error;
    }
  }
  return missing.size ? 'partial' : 'saved';
}
