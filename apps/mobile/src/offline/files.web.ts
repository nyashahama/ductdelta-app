/**
 * Web build (local verification only): there is no document directory, so
 * pending files are held as Blobs for the life of the page.
 */
import { ApiError, NetworkError } from '@/api/errors';
import { syncText } from '@/messages';

const blobs = new Map<string, Blob>();

// The selected image belongs to the browser, not an app-private picker cache.
export function deletePickerCopy(_uri: string): void {}

export function captureFiles(): string[] {
  return [...blobs.keys()];
}

export async function keepFile(sourceUri: string, name: string): Promise<{ uri: string; bytes: number }> {
  const blob = await (await fetch(sourceUri)).blob();
  const uri = `memory://pending/${name}`;
  blobs.set(uri, blob);
  return { uri, bytes: blob.size };
}

export async function uploadFile(uri: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<void> {
  const blob = blobs.get(uri);
  if (!blob) {
    throw new ApiError(410, { code: 'file_missing', detail: syncText.missingReload });
  }
  let response: Response;
  try {
    response = await fetch(url, { method: 'PUT', headers, body: blob, signal });
  } catch (error) {
    throw new NetworkError(error instanceof Error ? error.message : 'Upload failed', signal.aborted);
  }
  if (!response.ok) {
    throw new ApiError(response.status === 413 ? 413 : response.status >= 500 ? response.status : 503, {
      code: response.status === 413 ? 'too_large' : 'storage_unavailable',
    });
  }
}

export function deleteFiles(uris: string[]): void {
  for (const uri of uris) {
    const preview = previews.get(uri);
    if (preview) URL.revokeObjectURL(preview);
    previews.delete(uri);
    blobs.delete(uri);
  }
}

export function fileExists(uri: string): boolean {
  return blobs.has(uri);
}

const previews = new Map<string, string>();

/** An address an image component can show. */
export function previewUri(uri: string): string {
  const blob = blobs.get(uri);
  if (!blob) {
    return uri;
  }
  let url = previews.get(uri);
  if (!url) {
    url = URL.createObjectURL(blob);
    previews.set(uri, url);
  }
  return url;
}
