import type { LocalStore } from './database';
import { deleteFiles } from './files';

/** Only release app-owned captures. Pending, rejected and in-flight work from
 * every account still owns its files, even while the device is signed out. */
export async function deleteUnusedCaptures(store: LocalStore, candidates: string[]): Promise<void> {
  if (candidates.length === 0) return;
  await store.write(async db => {
    const files = await db.getAllAsync<{ local_uri: string }>('SELECT local_uri FROM local_attachments', []);
    // The sandbox root can change after an OS restore. Compare generated names.
    const name = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
    const attached = new Set(files.map(file => name(file.local_uri)));
    deleteFiles(candidates.filter(uri => !attached.has(name(uri))));
  }).catch(() => {
    // Without a reliable ownership check, leave the files for the next launch.
  });
}
