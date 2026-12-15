import { Cache } from './cache';
import { savePageImages } from './manualImages';
import { prepare } from './database';
import { nodeDatabase } from './nodeDatabase.testutil';
import { downloadPageImage, reconcilePageImages } from './pageImages';

const mockClearDiskCache = jest.fn<Promise<boolean>, []>(async () => true);
jest.mock('expo-image', () => ({ Image: { clearDiskCache: () => mockClearDiskCache() } }));

const mockContents = new Map<string, number>();
const mockDownload = jest.fn();
const dir = 'file:///cache/pages/';
const first = '019d0728-c44b-7996-8b9e-65674ea8cc81';
const second = '019d0728-c44b-7996-8b9e-65674ea8cc82';
let mockNext = 0;

jest.mock('@/api/ids', () => ({ uuidv7: () => [first, second][mockNext++] }));
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache/' },
  Directory: class {
    exists = true;
    readonly uri = 'file:///cache/pages/';
    list() {
      const { File } = jest.requireMock('expo-file-system');
      return [...mockContents.keys()].filter(key => key.startsWith(this.uri)).map(key => new File(key));
    }
  },
  File: class {
    static downloadFileAsync(...args: unknown[]) { return mockDownload(...args); }
    readonly uri: string;
    constructor(base: string | { uri: string }, name?: string) {
      this.uri = typeof base === 'string' ? base : base.uri + name;
    }
    get exists() { return mockContents.has(this.uri); }
    get size() { return mockContents.get(this.uri); }
    delete() { mockContents.delete(this.uri); }
  },
}));

beforeEach(() => { mockContents.clear(); mockDownload.mockReset(); mockNext = 0; });

it('retries the legacy viewer cache cleanup on restart and keeps the managed scan', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta('owner_user_id', 'tech');
  const page = { id: 'p', number: 4, document_id: 'manual', document_title: 'Fan', kind: 'procedure' as const,
    text: 'Inspect', warnings: [], image_url: '' };
  await cache.putLibrary('tech', 'model', [page], []);
  const uri = dir + first + '.png';
  mockContents.set(uri, 90);
  await cache.setPageImage('p', uri, 90);
  mockClearDiskCache.mockClear().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('No activity'));

  for (const count of [1, 2, 3, 3]) {
    await reconcilePageImages(await prepare(store.db));
    expect(mockClearDiskCache).toHaveBeenCalledTimes(count);
    expect((await cache.page('p'))?.image_url).toBe(uri);
    expect(mockContents.get(uri)).toBe(90);
  }
});

it('isolates simultaneous copies and removes an interrupted Android download without losing the completed scan', async () => {
  let interrupt!: () => void;
  mockDownload.mockImplementationOnce((_, file) => new Promise((_, reject) => {
    mockContents.set(file.uri, 4);
    interrupt = () => reject(new Error('connection interrupted'));
  })).mockImplementationOnce(async (_, file) => {
    mockContents.set(file.uri, 60);
    return file;
  });
  const interrupted = downloadPageImage('https://example.test/first');
  const finished = await downloadPageImage('https://example.test/second');
  expect(mockDownload.mock.calls[0][1].uri).not.toBe(finished.uri);
  interrupt();
  await expect(interrupted).rejects.toThrow('interrupted');
  expect([...mockContents]).toEqual([[finished.uri, 60]]);
});

it('does not report an empty download as a saved diagram', async () => {
  mockDownload.mockImplementationOnce(async (_, file) => {
    mockContents.set(file.uri, 0);
    return file;
  });
  await expect(downloadPageImage('https://example.test/page')).rejects.toThrow();
  expect(mockContents.size).toBe(0);
});

it('reconciles interrupted writes and moved or missing files before the cache opens', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta('owner_user_id', 'tech');
  const page = { document_id: 'manual', document_title: 'Fan', kind: 'procedure' as const, text: 'Disconnect', warnings: [], image_url: '' };
  await cache.putLibrary('tech', 'model', [{ ...page, id: 'p1', number: 1 }, { ...page, id: 'p2', number: 2 }], []);
  await cache.setPageImage('p1', 'file:///old-cache/pages/' + first + '.png', 50);
  await cache.setPageImage('p2', dir + 'missing.png', 100);
  mockContents.set(dir + first + '.png', 50);
  mockContents.set(dir + second + '.png', 20);
  mockContents.set(dir + 'another-file.txt', 12);
  mockContents.set('file:///cache/Camera/' + first + '.jpg', 80);
  await reconcilePageImages(store);
  expect((await cache.page('p1'))?.image_url).toBe(dir + first + '.png');
  expect((await cache.page('p2'))?.image_url).toBeNull();
  expect(await cache.pageImageBytes()).toBe(50);
  expect([...mockContents.keys()]).toEqual([dir + first + '.png', dir + 'another-file.txt', 'file:///cache/Camera/' + first + '.jpg']);
});

it('clears a large reclaimed cache in bulk before opening Day, retaining the text and warnings', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta('owner_user_id', 'tech');
  const page = { document_id: 'manual', document_title: 'Fan', kind: 'procedure' as const, text: 'Service', warnings: ['Isolate'], image_url: '' };
  const pages = Array.from({ length: 480 }, (_, i) => ({ ...page, id: `p${i + 1}`, number: i + 1 }));
  await cache.putLibrary('tech', 'model', pages, []);
  await store.db.runAsync("UPDATE cached_pages SET local_image_uri = 'file:///old/pages/' || id || '.png', image_bytes = 100000", []);
  const writes = jest.spyOn(store.db, 'runAsync');
  await reconcilePageImages(store);
  const count = writes.mock.calls.length;
  expect(await cache.pageImageBytes()).toBe(0);
  expect(await cache.page('p480')).toMatchObject({ image_url: null, warnings: ['Isolate'], text: 'Service' });
  expect(count).toBeLessThan(5);
});

it('keeps page text on a partial download and retries only the missing scan', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta('owner_user_id', 'tech');
  const page = { document_id: 'manual', document_title: 'Fan', kind: 'procedure' as const, text: 'Read the label', warnings: [] };
  const pages = [{ ...page, id: 'one', number: 1, image_url: 'https://example.test/1' },
    { ...page, id: 'two', number: 2, image_url: 'https://example.test/2' }];
  await cache.putLibrary('tech', 'model', pages, []);
  mockDownload.mockImplementationOnce(async (_, file) => {
    mockContents.set(file.uri, 24);
    return file;
  }).mockRejectedValueOnce(new Error('signal lost'));
  const { signal } = new AbortController();
  expect(await savePageImages(cache, pages, signal)).toBe('partial');
  expect((await cache.page('two'))?.text).toBe('Read the label');
  mockNext = 1;
  mockDownload.mockImplementationOnce(async (_, file) => {
    mockContents.set(file.uri, 75);
    return file;
  });
  expect(await savePageImages(cache, pages, signal)).toBe('saved');
  expect(mockDownload.mock.calls.map(([url]) => url)).toEqual([pages[0]!.image_url, pages[1]!.image_url, pages[1]!.image_url]);
  expect(await cache.pageImageBytes()).toBe(99);
});

it('releases a rejected file and stops downloading when the manual cache cannot fit the next scan', async () => {
  const store = await prepare(nodeDatabase());
  const cache = new Cache(store, 'tech');
  await cache.putMeta('owner_user_id', 'tech');
  const page = { document_id: 'manual', document_title: 'Fan', kind: 'procedure' as const, text: 'Disconnect', warnings: [] };
  const pages = [{ ...page, id: 'one', number: 1, image_url: 'https://example.test/1' },
    { ...page, id: 'two', number: 2, image_url: 'https://example.test/2' }];
  await cache.putLibrary('tech', 'model', pages, []);
  mockDownload.mockImplementationOnce(async (_, file) => {
    mockContents.set(file.uri, 260 * 1024 * 1024);
    return file;
  });
  expect(await savePageImages(cache, pages, new AbortController().signal)).toBe('full');
  expect(mockDownload).toHaveBeenCalledTimes(1);
  expect(mockContents.size).toBe(0);
  expect(await cache.pageImageBytes()).toBe(0);
});
