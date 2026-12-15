import { ApiClient } from '@/api/client';
import { createUpload } from '@/api/endpoints';
import { deletePickerCopy, keepFile, uploadFile } from '@/offline/files';

import { pickPhoto, uploadNow } from './photo';

const mockRender = jest.fn();
const mockPick = jest.fn();
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: () => ({ renderAsync: mockRender }) }, SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: () => mockPick() }));
jest.mock('@/api/endpoints', () => ({ createUpload: jest.fn() }));
jest.mock('@/offline/files', () => ({
  uploadFile: jest.fn(), deletePickerCopy: jest.fn(), keepFile: jest.fn(), previewUri: (uri: string) => uri,
}));
jest.mock('@/api/ids', () => ({ uuidv7: () => 'test-photo' }));

const api = {} as ApiClient;
const photo = { kind: 'photo' as const, localRef: 'local://one', localUri: 'file:///one', contentType: 'image/jpeg', bytes: 3000 };
const slot = { key: 'key', put_url: 'https://images.test/one', required_headers: {}, expires_at: '2026-12-12T18:00:00Z' };

beforeEach(() => { jest.clearAllMocks(); });

it('releases the picker copy after processing it, even on a decode error', async () => {
  const asset = { uri: 'file:///cache/ImagePicker/one.jpg', width: 800, height: 600 };
  mockPick.mockResolvedValue({ assets: [asset], canceled: false });
  mockRender.mockResolvedValueOnce({ saveAsync: async () => ({ uri: 'file:///processed.jpg' }) });
  jest.mocked(keepFile).mockResolvedValueOnce({ uri: 'pending/test-photo.jpg', bytes: 1234 });
  await expect(pickPhoto()).resolves.toMatchObject({ localUri: 'pending/test-photo.jpg' });
  expect(deletePickerCopy).toHaveBeenCalledWith(asset.uri);
  mockRender.mockRejectedValueOnce(new Error('Cannot decode'));
  await expect(pickPhoto()).rejects.toThrow('Cannot decode');
  expect(deletePickerCopy).toHaveBeenCalledTimes(2);
});

it('waits through a refused photo slot, then uploads the original file once', async () => {
  jest.useFakeTimers();
  try {
    const send = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 429, text: async () => '{"code":"rate_limited"}', headers: new Headers({ 'Retry-After': '1' }) })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify(slot), headers: new Headers() });
    const client = new ApiClient({
      baseUrl: 'https://api.test', appVersion: '1.0.0', getToken: () => 'tech',
      onUnauthorized: jest.fn(), onUpgradeRequired: jest.fn(), fetch: send,
    });
    jest.mocked(createUpload).mockImplementationOnce(jest.requireActual('@/api/endpoints').createUpload);
    const saved = expect(uploadNow(client, photo, new AbortController().signal)).resolves.toBe('key');
    await jest.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    expect(uploadFile).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await saved;
    expect(send).toHaveBeenCalledTimes(2);
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(uploadFile).toHaveBeenCalledWith(photo.localUri, slot.put_url, slot.required_headers, expect.anything());
  } finally {
    jest.useRealTimers();
  }
});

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
