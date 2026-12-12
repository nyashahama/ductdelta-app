import { Directory, File, Paths } from 'expo-file-system';

function folder(): Directory {
  const dir = new Directory(Paths.cache, 'pages');
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

/** The OS may reclaim cache files without removing the corresponding SQLite rows. */
export function localPageImages(): Set<string> {
  return new Set(folder().list().map(file => file.uri));
}

/** Saves a manual page image for offline use (design/17-mobile.md §3). */
export async function downloadPageImage(id: string, url: string, signal?: AbortSignal): Promise<{ uri: string; bytes: number }> {
  const target = new File(folder(), `${id}.png`);
  const file = await File.downloadFileAsync(url, target, { idempotent: true, signal });
  return { uri: file.uri, bytes: file.size ?? 0 };
}

export function deletePageImages(uris: string[]): void {
  for (const uri of uris) {
    try {
      const file = new File(uri);
      if (file.exists) {
        file.delete();
      }
    } catch {
      // Already gone.
    }
  }
}
