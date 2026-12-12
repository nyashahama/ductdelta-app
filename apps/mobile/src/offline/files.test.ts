import { ApiError, NetworkError } from '@/api/errors';

import { Cache } from './cache';
import { prepare } from './database';
import { deleteUnusedCaptures } from './captures';
import { pendingFiles, uploadFile } from './files';
import { nodeDatabase } from './nodeDatabase.testutil';
import { Outbox } from './outbox';

const mockUpload = jest.fn();
const mockDelete = jest.fn();
const mockFiles: string[] = [];
const pending = 'file:///documents/pending/';
const photo = '01999724-7596-7707-8a20-fd53f31d5d08.jpg';
const clip = '01999724-7596-7707-8a20-fd53f31d5d07.m4a';
const unused = '01999724-7596-7707-8a20-fd53f31d5d09.jpg';

jest.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents/' },
  Directory: class {
    exists = true;
    list() {
      const { File } = jest.requireMock('expo-file-system');
      return mockFiles.map(uri => new File(uri));
    }
  },
  File: class {
    readonly exists: boolean;
    readonly uri: string;
    readonly name: string;
    constructor(uri: string) {
      this.exists = uri !== 'missing';
      this.uri = uri;
      this.name = uri.split('/').at(-1)!;
    }
    delete() { mockDelete(this.uri); }
    upload = (...args: unknown[]) => mockUpload(...args);
  },
  UploadType: { BINARY_CONTENT: 0 },
}));

beforeEach(() => { mockUpload.mockReset(); mockDelete.mockReset(); mockFiles.length = 0; });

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

it('cleans abandoned captures only after queued and rejected evidence from every account is protected', async () => {
  const store = await prepare(nodeDatabase());
  mockFiles.push(...[photo, clip, unused, 'personal-photo.jpg', 'notes.txt'].map(name => pending + name));
  const cache = new Cache(store, 'a');
  const queue = async (user: string, file: string) => {
    await cache.putMeta('owner_user_id', user);
    const outbox = new Outbox(store, user);
    await outbox.enqueue({
      id: user, resourceId: user, method: 'POST', path: '/v1/jobs', body: {},
      attachments: [{ kind: file === photo ? 'photo' : 'audio', localRef: 'local://' + file, localUri: pending + file,
        contentType: file === photo ? 'image/jpeg' : 'audio/mp4', bytes: 10 }],
    });
    return outbox;
  };
  const initial = await queue('a', photo);
  await initial.needsAttention('a', 409, null, 'Needs review');
  await queue('b', clip);
  await deleteUnusedCaptures(store, pendingFiles());
  expect(mockDelete.mock.calls).toEqual([[pending + unused]]);
});

it('never deletes captures when local attachment ownership could not be checked', async () => {
  const store = await prepare(nodeDatabase());
  await store.db.execAsync('DROP TABLE local_attachments');
  await deleteUnusedCaptures(store, [pending + unused]);
  expect(mockDelete).not.toHaveBeenCalled();
});
