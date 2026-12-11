import { ApiError, NetworkError } from '@/api/errors';

import { uploadFile } from './files';

const mockUpload = jest.fn();

jest.mock('expo-file-system', () => ({
  File: class {
    readonly exists: boolean;
    constructor(uri: string) { this.exists = uri !== "missing"; }
    upload = (...args: unknown[]) => mockUpload(...args);
  },
  UploadType: { BINARY_CONTENT: 0 },
}));

beforeEach(() => { mockUpload.mockReset(); });

it('holds missing local evidence for review without an endless network retry', async () => {
  await expect(uploadFile('missing', 'https://fixture.test', {}, new AbortController().signal))
    .rejects.toMatchObject({ status: 410, code: 'file_missing' });
  expect(mockUpload).not.toHaveBeenCalled();
});

it('retries a failed connection or expired upload link but never confirms a redirect', async () => {
  const put = () => uploadFile('exists', 'https://fixture.test', {}, new AbortController().signal);
  mockUpload.mockRejectedValueOnce(new Error('connection lost'));
  await expect(put()).rejects.toBeInstanceOf(NetworkError);
  for (const status of [302, 403, 500]) {
    mockUpload.mockResolvedValueOnce({ status });
    await expect(put()).rejects.toBeInstanceOf(ApiError);
  }
  mockUpload.mockResolvedValueOnce({ status: 204 });
  await expect(put()).resolves.toBeUndefined();
});
