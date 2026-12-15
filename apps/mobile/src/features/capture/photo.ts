import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import type { ApiClient } from '@/api/client';
import { createUpload } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import { deletePickerCopy, keepFile, previewUri, uploadFile } from '@/offline/files';
import { localRefPrefix, type AttachmentInput } from '@/offline/outbox';

/** design/17-mobile.md §3: 2048 px long edge, JPEG quality 0.85. */
export const maxPhotoEdge = 2048;
export const photoQuality = 0.85;

export type CapturedPhoto = AttachmentInput & { previewUri: string };

export function resizeTarget(width: number, height: number): { width: number } | { height: number } | null {
  if (Math.max(width, height) <= maxPhotoEdge) {
    return null;
  }
  return width >= height ? { width: maxPhotoEdge } : { height: maxPhotoEdge };
}

/** Compresses a captured photo and saves it with the pending uploads. */
export async function preparePhoto(uri: string, width: number, height: number): Promise<CapturedPhoto> {
  const context = ImageManipulator.manipulate(uri);
  const target = resizeTarget(width, height);
  if (target) {
    context.resize(target);
  }
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ compress: photoQuality, format: SaveFormat.JPEG });
  const id = uuidv7();
  const kept = await keepFile(saved.uri, `${id}.jpg`);
  return { localRef: `${localRefPrefix}${id}`, kind: 'photo', contentType: 'image/jpeg', localUri: kept.uri, bytes: kept.bytes, previewUri: previewUri(kept.uri) };
}

export async function pickPhoto(): Promise<CapturedPhoto | null> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, exif: false });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) {
    return null;
  }
  try {
    return await preparePhoto(asset.uri, asset.width, asset.height);
  } finally {
    deletePickerCopy(asset.uri);
  }
}

/** Upload immediately for identification or a diagnosis that needs a connection. */
export async function uploadNow(api: ApiClient, file: Omit<AttachmentInput, 'localRef'>, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error('Upload cancelled.');
  // Rate limiting happens before a slot is issued. Sync has its own backoff.
  const slot = await createUpload(api, { kind: file.kind, content_type: file.contentType, bytes: file.bytes },
    { signal, retryBriefRefusal: true });
  if (signal?.aborted) throw new Error('Upload cancelled.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel);
  try {
    await uploadFile(file.localUri, slot.put_url, slot.required_headers, controller.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  return slot.key;
}
