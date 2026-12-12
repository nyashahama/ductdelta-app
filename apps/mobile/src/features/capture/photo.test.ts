import type { ApiClient } from '@/api/client';
import { createUpload } from '@/api/endpoints';
import { uploadFile } from '@/offline/files';

import { uploadNow } from './photo';

jest.mock('expo-image-manipulator', () => ({}));
jest.mock('expo-image-picker', () => ({}));
jest.mock('@/api/endpoints', () => ({ createUpload: jest.fn() }));
jest.mock('@/offline/files', () => ({ uploadFile: jest.fn() }));
jest.mock('@/api/ids', () => ({}));

const api = {} as ApiClient;
const photo = { kind: 'photo' as const, localRef: 'local://one', localUri: 'file:///one', contentType: 'image/jpeg', bytes: 3000 };
const slot = { key: 'key', put_url: 'https://images.test/one', required_headers: {}, expires_at: '2026-12-12T18:00:00Z' };

it('does not start an upload when the technician cancels while waiting for a slot', async () => {
  const controller = new AbortController();
  jest.mocked(createUpload).mockImplementationOnce(async () => {
    controller.abort();
    return slot;
  });
  await expect(uploadNow(api, photo, controller.signal)).rejects.toThrow();
  expect(uploadFile).not.toHaveBeenCalled();
});

it('removes its cancellation listener after an upload, even when the PUT failed', async () => {
  const controller = new AbortController();
  const remove = jest.spyOn(controller.signal, 'removeEventListener');
  jest.mocked(createUpload).mockResolvedValueOnce(slot);
  jest.mocked(uploadFile).mockRejectedValueOnce(new Error('network'));
  await expect(uploadNow(api, photo, controller.signal)).rejects.toThrow('network');
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
});
