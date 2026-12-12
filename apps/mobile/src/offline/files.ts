/**
 * Photos and voice clips waiting to upload live in documentDirectory/pending/
 * (design/17-mobile.md §3), so they survive restarts until their mutation syncs.
 */
import { Directory, File, Paths, UploadType } from 'expo-file-system';

import { ApiError, NetworkError } from '@/api/errors';

const captureName = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:jpg|m4a)$/i;

// iOS can move Documents during an update. Resolve both relative paths and
// earlier absolute paths inside this installation, only for our own captures.
function localFile(uri: string): File {
  const start = uri.lastIndexOf('/') + 1;
  const name = uri.slice(start);
  const folder = uri.slice(0, start);
  const legacy = folder.startsWith('file:///') && (folder.endsWith('/Documents/pending/') || folder.endsWith('/files/pending/'));
  if ((folder === 'pending/' || legacy) && captureName.test(name)) {
    return new File(Paths.document, 'pending', name);
  }
  return new File(uri);
}

function pendingDirectory(): Directory {
  const directory = new Directory(Paths.document, 'pending');
  if (!directory.exists) {
    directory.create({ intermediates: true, idempotent: true });
  }
  return directory;
}

// Never include files selected from another app or unrelated documents.
export function pendingFiles(): string[] {
  try {
    const dir = new Directory(Paths.document, 'pending');
    if (!dir.exists) return [];
    return dir.list().filter(file => file instanceof File && captureName.test(file.name)).map(file => file.uri);
  } catch {
    return [];
  }
}

/** Moves a captured file into the pending folder and reports its size. */
export async function keepFile(sourceUri: string, name: string): Promise<{ uri: string; bytes: number }> {
  const target = new File(pendingDirectory(), name);
  const source = new File(sourceUri);
  if (target.exists) {
    target.delete();
  }
  await source.move(target);
  return { uri: `pending/${name}`, bytes: target.size };
}

export async function uploadFile(uri: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<void> {
  if (!fileExists(uri)) {
    throw new ApiError(410, { code: 'file_missing', detail: 'The photo or recording is missing from this phone.' });
  }
  let status: number;
  try {
    const result = await localFile(uri).upload(url, { httpMethod: 'PUT', uploadType: UploadType.BINARY_CONTENT, headers, signal });
    status = result.status;
  } catch (error) {
    throw new NetworkError(error instanceof Error ? error.message : 'Upload failed', signal.aborted);
  }
  if (status < 200 || status >= 300) {
    // Storage errors are XML, not problem details. A rejected signature or an
    // expired URL resolves with a fresh slot, so only size is permanent.
    throw new ApiError(status === 413 ? 413 : status >= 500 ? status : 503, { code: status === 413 ? 'too_large' : 'storage_unavailable' });
  }
}

export function deleteFiles(uris: string[]): void {
  for (const uri of uris) {
    try {
      const file = localFile(uri);
      if (file.exists) {
        file.delete();
      }
    } catch {
      // Already gone.
    }
  }
}

export function fileExists(uri: string): boolean {
  try {
    return localFile(uri).exists;
  } catch {
    return false;
  }
}

/** An address an image component can show. */
export function previewUri(uri: string): string {
  return localFile(uri).uri;
}
