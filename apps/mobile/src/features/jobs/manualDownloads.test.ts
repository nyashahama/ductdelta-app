import { savedCoverage, dayManuals, loadDayManuals } from './manualDownloads';

const unit = (id: string, model = id) => ({ id, equipment_model_id: model, has_manuals: true });

afterEach(() => { jest.useRealTimers(); });

it('requests one representative unit per available model in visit order', () => {
  const plan = dayManuals([unit('first', 'A'), null, { ...unit('second'), has_manuals: false },
    unit('third', 'A'), unit('last', 'B')]);
  expect(plan).toEqual([['A', 'first'], ['B', 'last']]);
});

it('spreads a full workday across time, skips intact copies and continues after a failed manual', async () => {
  jest.useFakeTimers({ now: 0 });
  const plan = dayManuals(Array.from({ length: 25 }, (_, n) => unit(String(n))));
  const starts: [string, number][] = [];
  const saved = loadDayManuals(plan, new AbortController().signal, async model => model === '1', async (_, id) => {
    starts.push([id, Date.now()]);
    if (id === '0') throw new Error('missing manual');
    return true;
  });
  await jest.advanceTimersByTimeAsync(500);
  expect(starts).toEqual([['0', 0]]);
  await jest.advanceTimersByTimeAsync(24_000);
  expect(starts).toHaveLength(24);
  expect(starts[1]).toEqual(['2', 1_000]);
  expect(starts.at(-1)).toEqual(['24', 23_000]);
  expect(await saved).toBe(false);
});

it('finishes a slow download before starting another and stops when the account or day changes', async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  const load = jest.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 4_000));
    return true;
  });
  const result = loadDayManuals(dayManuals([unit('a'), unit('b'), unit('c')]), controller.signal, async () => false, load);
  await jest.advanceTimersByTimeAsync(3_500);
  expect(load).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(500);
  expect(load).toHaveBeenCalledTimes(2);
  controller.abort();
  await jest.advanceTimersByTimeAsync(8_000);
  expect(load).toHaveBeenCalledTimes(2);
  expect(await result).toBe(false);
});

it('rechecks the next unit in case the technician already opened its manual while waiting', async () => {
  jest.useFakeTimers();
  const load = jest.fn(async () => true);
  const ready = new Set<string>();
  const result = loadDayManuals(dayManuals([unit('a'), unit('b')]), new AbortController().signal,
    async model => ready.has(model), load);
  await jest.advanceTimersByTimeAsync(200);
  ready.add('b');
  await jest.advanceTimersByTimeAsync(2_000);
  expect(load).toHaveBeenCalledTimes(1);
  expect(await result).toBe(true);
});

it('checks actual local files before claiming saved scans and reports partial coverage', async () => {
  const pages = [{ id: 'a', has_scan: 1 }, { id: 'b', has_scan: 0 }];
  const cache = {
    listSavedPages: jest.fn().mockResolvedValueOnce([]).mockResolvedValue(pages),
    pagesWithoutImages: jest.fn().mockImplementationOnce((_ids, exists) => exists('missing.png') ? [] : ['a'])
      .mockImplementation((_ids, exists) => exists('real.png') ? [] : ['a']),
  };
  const images = () => new Set(['real.png']);
  expect(await savedCoverage(cache, 'model', images)).toBe('none');
  expect(await savedCoverage(cache, 'model', images)).toBe('text');
  expect(await savedCoverage(cache, 'model', images)).toBe('partial');
  expect(await savedCoverage(cache, 'model', () => null)).toBe('text');
  expect(cache.listSavedPages).toHaveBeenCalledWith('model');
  cache.listSavedPages.mockRejectedValueOnce(new Error('storage'));
  await expect(savedCoverage(cache, 'model', images)).rejects.toThrow('storage');
});
