import { ApiError, NetworkError } from '@/api/errors';

import { Cache } from './cache';
import { prepare } from './database';
import { deleteUnusedCaptures } from './captures';
import { captureFiles, deleteFiles, deletePickerCopy, fileExists, keepFile, previewUri, uploadFile } from './files';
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
  Paths: { document: 'file:///documents/', cache: 'file:///cache/' },
  Directory: class {
    exists = true;
    readonly uri: string;
    constructor(base: string, name: string) { this.uri = base + name + '/'; }
    list() {
      const { File } = jest.requireMock('expo-file-system');
      return mockFiles.filter(uri => uri.slice(0, uri.lastIndexOf('/') + 1) === this.uri).map(uri => new File(uri));
    }
  },
  File: class {
    readonly exists: boolean;
    readonly uri: string;
    readonly name: string;
    readonly size = 1700;
    constructor(base: string | { uri: string }, ...parts: string[]) {
      const dir = typeof base === 'string' ? base : base.uri;
      this.uri = [dir.replace(/\/$/, ''), ...parts].join('/');
      this.exists = this.uri !== 'missing' && !this.uri.includes('/old-app/') && !this.uri.startsWith('pending/');
      this.name = this.uri.split('/').at(-1)!;
    }
    async move() {}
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
  await deleteUnusedCaptures(store, captureFiles());
  expect(mockDelete.mock.calls).toEqual([[pending + unused]]);
});

it('finds interrupted app captures without sweeping unrelated photos, cache files or directories', () => {
  const copies = [
    'file:///cache/Camera/' + photo,
    'file:///cache/ImagePicker/' + photo.replace('.jpg', '.HEIC'),
    'file:///cache/ImageManipulator/' + unused,
    'file:///cache/Audio/recording-' + clip,
    'file:///cache/ExpoAudio/recording-' + clip,
  ];
  mockFiles.push(...copies, 'file:///cache/' + photo, 'file:///cache/Camera/other/' + photo,
    'file:///cache/Audio/' + clip, 'file:///cache/Audio/recording-voice.m4a',
    'file:///cache/ImagePicker/photo.jpg', 'file:///cache/ImagePicker/' + clip);
  expect(captureFiles().sort()).toEqual(copies.sort());
});

it('removes only the picker copy from this app after preparing a photo', () => {
  const picker = 'file:///cache/ImagePicker/';
  for (const uri of [pending + photo, 'file:///photos/' + photo, 'content://ImagePicker/' + photo,
    'file:///else/cache/ImagePicker/' + photo, picker + '../' + photo, picker + 'note.jpg', picker + clip]) {
    deletePickerCopy(uri);
  }
  expect(mockDelete).not.toHaveBeenCalled();
  deletePickerCopy(picker + photo);
  expect(mockDelete.mock.calls).toEqual([[picker + photo]]);
});

it('never deletes captures when local attachment ownership could not be checked', async () => {
  const store = await prepare(nodeDatabase());
  await store.db.execAsync('DROP TABLE local_attachments');
  await deleteUnusedCaptures(store, [pending + unused]);
  expect(mockDelete).not.toHaveBeenCalled();
});

it.each([photo, clip])('keeps the queued path relative for %s and resolves it for previews', async name => {
  const kept = await keepFile('file:///cache/input', name);
  expect(kept).toEqual({ uri: 'pending/' + name, bytes: 1700 });
  expect(previewUri(kept.uri)).toBe(pending + name);
  expect(fileExists(kept.uri)).toBe(true);
});

it.each([photo, clip])('finds and retires %s from an earlier app container after an update', async name => {
  const original = 'file:///old-app/Documents/pending/' + name;
  mockUpload.mockResolvedValueOnce({ status: 204 });
  await uploadFile(original, 'https://fixture.test', {}, new AbortController().signal);
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(previewUri(original)).toBe(pending + name);
  deleteFiles([original]);
  expect(mockDelete).toHaveBeenCalledWith(pending + name);
});

it('never substitutes a queued upload for a file from another directory', () => {
  for (const uri of ['file:///old-app/Cache/' + photo, 'file:///old-app/Documents/pending/not-a-capture.jpg']) {
    expect(fileExists(uri)).toBe(false);
    deleteFiles([uri]);
  }
  expect(mockDelete).not.toHaveBeenCalled();
});

it('retains a transferred fault photo for offline review without another upload when adding to a visit', async () => {
  const store = await prepare(nodeDatabase());
  await new Cache(store, 'a').putMeta('owner_user_id', 'a');
  const box = new Outbox(store, 'a');
  const key = 't/a/uploads/123';
  const localUri = 'pending/' + photo;
  const path = '/v1/sessions/visit/events';
  await box.enqueue({
    before: [{ id: 'words', method: 'POST', path, body: { id: 'words', kind: 'note', payload: { v: 1, text: 'Rattling' } } }],
    id: 'shot', resourceId: 'visit', method: 'POST', path,
    body: { id: 'shot', kind: 'photo', payload: { v: 1, key } },
    attachments: [{ localRef: 'local://' + photo, localUri, kind: 'photo', contentType: 'image/jpeg', bytes: 21, uploadedKey: key }],
  });
  expect((await box.pending(3)).map(row => row.id)).toEqual(['words', 'shot']);
  expect(await box.attachments(['shot'])).toMatchObject([{ uploaded_key: key }]);
  expect(await box.visitPhoto('visit', 'shot')).toBe(localUri);
  expect(await new Outbox(store, 'b').visitPhoto('visit', 'shot')).toBeNull();
  expect(await box.complete('shot')).toEqual([localUri]);
});

it('reads a refused photo only for its own expired upload until retry', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'a');
  await cache.putMeta('owner_user_id', 'a');
  const box = new Outbox(store, 'a');
  const key = 't/a/uploads/123';
  const localUri = 'pending/' + photo;
  const read = () => box.visitPhoto('visit', 'shot', 'refused');
  await box.enqueue({
    id: 'shot', resourceId: 'visit', method: 'POST', path: '/v1/sessions/visit/events',
    body: { id: 'shot', kind: 'photo', payload: { v: 1, key } },
    attachments: [{ localRef: 'local://' + photo, localUri, kind: 'photo', contentType: 'image/jpeg', bytes: 21, uploadedKey: key }],
  });
  expect(await read()).toBeNull();
  await box.markSyncing(['shot']);
  await box.needsAttention('shot', 404, { code: 'not_found' }, 'Missing visit');
  expect(await read()).toBeNull();
  await box.retry('shot');
  await box.markSyncing(['shot']);
  await box.needsAttention('shot', 404, { code: 'upload_not_found' }, 'Expired');
  expect(await box.visitPhoto('visit', 'shot')).toBeNull();
  expect(await read()).toBe(localUri);
  expect(await box.visitPhoto('another', 'shot', 'refused')).toBeNull();
  expect(await box.visitPhoto('visit', 'another', 'refused')).toBeNull();
  expect(await new Outbox(store, 'b').visitPhoto('visit', 'shot', 'refused')).toBeNull();
  await cache.putMeta('owner_user_id', 'b');
  expect(await read()).toBeNull();
  await cache.putMeta('owner_user_id', 'a');
  await box.retry('shot');
  expect(await read()).toBeNull();
  expect(await box.visitPhoto('visit', 'shot')).toBe(localUri);
});

it('keeps the unsent visit photo readable only for its technician, event and visit until sync confirms it', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'a');
  await cache.putMeta('owner_user_id', 'a');
  const box = new Outbox(store, 'a');
  const localRef = 'local://' + photo;
  const attachment = { kind: 'photo' as const, localRef, localUri: 'pending/' + photo, contentType: 'image/jpeg', bytes: 21 };
  await box.enqueue({
    id: 'shot', resourceId: 'visit', method: 'POST', path: '/v1/sessions/visit/events',
    body: { id: 'shot', kind: 'photo', payload: { v: 1, key: localRef } }, attachments: [attachment],
  });
  expect(await box.visitPhoto('visit', 'shot')).toBe(attachment.localUri);
  expect(await box.visitPhoto('another', 'shot')).toBeNull();
  expect(await box.visitPhoto('visit', 'another')).toBeNull();
  expect(await new Outbox(store, 'b').visitPhoto('visit', 'shot')).toBeNull();
  const [queued] = await box.attachments(['shot']);
  await box.markUploaded(queued!, 't/a/uploads/123');
  expect(await box.visitPhoto('visit', 'shot')).toBe(attachment.localUri);
  await cache.putMeta('owner_user_id', 'b');
  expect(await box.visitPhoto('visit', 'shot')).toBeNull();
  await cache.putMeta('owner_user_id', 'a');
  await box.complete('shot');
  expect(await box.visitPhoto('visit', 'shot')).toBeNull();
});

it('keeps the exact uploaded photo through an invalid transition and retries under its original identity', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'a');
  await cache.putMeta('owner_user_id', 'a');
  const box = new Outbox(store, 'a');
  const key = 't/a/uploads/123';
  const localUri = 'pending/' + photo;
  await box.enqueue({
    id: 'shot', resourceId: 'visit', method: 'POST', path: '/v1/sessions/visit/events',
    body: { id: 'shot', kind: 'photo', payload: { v: 1, key } },
    attachments: [{ localRef: 'local://' + photo, localUri, kind: 'photo', contentType: 'image/jpeg', bytes: 21, uploadedKey: key }],
  });
  await box.markSyncing(['shot']);
  await box.needsAttention('shot', 409, { code: 'invalid_transition' }, 'Changed');
  expect(await box.visitPhoto('visit', 'shot', 'refused')).toBe(localUri);
  expect(await box.visitPhoto('visit', 'shot')).toBeNull();
  expect(await box.visitPhoto('other', 'shot', 'refused')).toBeNull();
  expect(await new Outbox(store, 'b').visitPhoto('visit', 'shot', 'refused')).toBeNull();
  await cache.putMeta('owner_user_id', 'b');
  expect(await box.visitPhoto('visit', 'shot', 'refused')).toBeNull();
  await cache.putMeta('owner_user_id', 'a');
  expect(await box.retry('shot')).toBe(true);
  expect(await box.visitPhoto('visit', 'shot')).toBe(localUri);
  expect(await box.visitPhoto('visit', 'shot', 'refused')).toBeNull();
  expect(await box.attachments(['shot'])).toEqual([expect.objectContaining({ uploaded_key: key })]);
  await box.markSyncing(['shot']);
  await box.needsAttention('shot', 409, { code: 'idempotency_mismatch' }, 'Another upload');
  expect(await box.visitPhoto('visit', 'shot', 'refused')).toBeNull();
});
