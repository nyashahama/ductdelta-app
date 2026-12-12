import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import type { ApiClient } from '@/api/client';
import { createUpload } from '@/api/endpoints';
import { uuidv7 } from '@/api/ids';
import { keepFile, previewUri, uploadFile } from '@/offline/files';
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
  return preparePhoto(asset.uri, asset.width, asset.height);
}

/** Uploads straight away, for features that need the key now (nameplate reading). */
export async function uploadNow(api: ApiClient, photo: AttachmentInput, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error('Upload cancelled.');
  const slot = await createUpload(api, { kind: photo.kind, content_type: photo.contentType, bytes: photo.bytes }, signal);
  if (signal?.aborted) throw new Error('Upload cancelled.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel);
  try {
    await uploadFile(photo.localUri, slot.put_url, slot.required_headers, controller.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  return slot.key;
}
