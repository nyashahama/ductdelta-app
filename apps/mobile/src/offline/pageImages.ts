import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';

import { uuidv7 } from '@/api/ids';

import type { LocalStore } from './database';

function folder(): Directory {
  const dir = new Directory(Paths.cache, 'pages');
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

const scanName = /\/pages\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.png$/i;

/** The OS may reclaim cache files without removing the corresponding SQLite rows. */
export function localPageImages(): Set<string> {
  return new Set(folder().list().map(file => file.uri).filter(uri => scanName.test(uri)));
}

/** Android streams into the destination. A second request for the same
 * shared page must never truncate a committed file or another request. */
export async function downloadPageImage(url: string, signal?: AbortSignal): Promise<{ uri: string; bytes: number }> {
  const target = new File(folder(), `${uuidv7()}.png`);
  try {
    const file = await File.downloadFileAsync(url, target, { signal });
    const bytes = file.size;
    if (!bytes || signal?.aborted) throw new Error('Incomplete page download');
    return { uri: file.uri, bytes };
  } catch (error) {
    deletePageImages([target.uri]);
    throw error;
  }
}

export function deletePageImages(uris: string[]): void {
  for (const uri of uris) {
    if (!scanName.test(uri)) continue;
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch {
      // The next cold start checks for abandoned downloads again.
    }
  }
}

// Earlier viewers left private copies outside the managed page folder.
// Expo Image clears only its own disk cache, never the upload queue.
async function clearLegacyViewerCache(store: LocalStore) {
  const key = 'viewer-cache-cleared';
  if (await store.first('SELECT 1 FROM sync_meta WHERE key = ?', [key])) return;
  if (await Image.clearDiskCache()) {
    await store.write(db => db.runAsync('INSERT OR IGNORE INTO sync_meta (key, value) VALUES (?, ?)', [key, 'true']));
  }
}

/** Before any downloads start, identify interrupted writes and recover
 * recorded scans if the OS moved the app sandbox. Page text is independent. */
export async function reconcilePageImages(store: LocalStore): Promise<void> {
  // On Android the activity can disappear during startup. Retry next launch.
  await clearLegacyViewerCache(store).catch(() => undefined);
  try {
    const name = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
    const files = new Map([...localPageImages()].map(uri => [name(uri), uri]));
    await store.transaction(async db => {
      const pages = await db.getAllAsync<{ id: string; local_image_uri: string }>(
        'SELECT id, local_image_uri FROM cached_pages WHERE local_image_uri IS NOT NULL', []);
      // The OS may reclaim the whole folder. Avoid one native round trip
      // per missing scan while Day is waiting for the database to open.
      const repairs = new Map<string, string | null>();
      for (const { id, local_image_uri: old } of pages) {
        const uri = files.get(name(old));
        files.delete(name(old));
        if (uri !== old) repairs.set(id, uri ?? null);
      }
      if (repairs.size) {
        await db.runAsync(`UPDATE cached_pages AS page
          SET local_image_uri = repair.value,
              image_bytes = CASE WHEN repair.value IS NULL THEN 0 ELSE page.image_bytes END
          FROM json_each(?) AS repair WHERE page.id = repair.key`, [JSON.stringify(Object.fromEntries(repairs))]);
      }
    });
    deletePageImages([...files.values()]);
  } catch {
    // Never erase unidentified files or block sign-in on a cache failure.
  }
}
