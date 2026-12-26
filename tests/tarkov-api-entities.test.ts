/**
 * Tests for the json.tarkov.dev adapter (tarkov-api module)
 */

import { afterEach, describe, expect, it, vi } from './test-support.js';

import {
  fetchTasks,
  fetchLocaleBundle,
  fetchRawEntities,
  findTaskById,
  validateTaskOverride,
  type TaskData,
} from '../src/lib/index.js';
import { mockEndpoints, baseRoutes } from './tarkov-api-fixture.js';
describe('tarkov-api (json.tarkov.dev adapter)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('includes quest and dictionary-only item locale fields without interpreting task IDs as items', async () => {
    const questId = '688896b3ea36baf84d085544';
    const dictionaryId = '688896b3ea36baf84d085545';
    const taskId = '688896b3ea36baf84d085546';
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: { [taskId]: { id: taskId, name: 'task name' } },
            questItems: [{ id: questId, name: `${questId} Name` }],
          },
        },
        'regular/tasks_en': {
          data: {
            [`${questId} Name`]: 'Quest item',
            [`${questId} Description`]: 'Quest description',
            [`${taskId} Name`]: 'Task title',
          },
        },
        'regular/items_en': {
          data: {
            [`${dictionaryId} Name`]: 'Dictionary item',
            [`${dictionaryId} ShortName`]: 'Short',
          },
        },
      })
    );
    const bundle = await fetchLocaleBundle();
    expect(bundle.itemsById.get(questId)?.description).toBe(`${questId} Description`);
    expect(bundle.itemsById.get(dictionaryId)?.shortName).toBe(`${dictionaryId} ShortName`);
    expect(bundle.itemsById.has(taskId)).toBe(false);
    expect(bundle.itemsLocale[`${questId} Description`]).toBe('Quest description');
    expect(bundle.itemCatalogComplete).toBe(true);
  });

  it.each(
    [null, [null], [{ name: 'missing ID' }], [{ id: 'q' }, { id: 'q' }]].map((questItems) => [
      questItems,
    ])
  )('rejects malformed present quest-item locale catalogs: %j', async (questItems) => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': { data: { tasks: { t: { id: 't' } }, questItems } },
      })
    );
    await expect(fetchLocaleBundle()).rejects.toThrow(/quest/);
  });

  it.each([[null], [{ name: 'missing ID' }], [{ id: 'i' }, { id: 'i' }]].map((items) => [items]))(
    'rejects malformed primary item locale catalogs instead of dropping records: %j',
    async (items) => {
      mockEndpoints(
        baseRoutes('regular', {
          'regular/tasks': { data: { tasks: { t: { id: 't' } }, questItems: [] } },
          'regular/items': { data: { items } },
        })
      );
      await expect(fetchLocaleBundle()).rejects.toThrow(/item/);
    }
  );

  it('keeps absent quest-item locale catalogs incomplete while accepting explicitly empty ones', async () => {
    const routes = baseRoutes('regular');
    mockEndpoints(routes);
    expect((await fetchLocaleBundle()).itemCatalogComplete).toBe(false);
    routes['regular/tasks'] = { data: { tasks: { t: { id: 't' } }, questItems: [] } };
    mockEndpoints(routes);
    expect((await fetchLocaleBundle()).itemCatalogComplete).toBe(true);
  });

  it.each(['t name', ' '])(
    'does not use empty or unresolved dictionary text as comparison evidence: %s',
    async (text) => {
      mockEndpoints(
        baseRoutes('regular', {
          'regular/tasks': { data: { tasks: { t: { id: 't', name: 't name' } } } },
          'regular/tasks_en': { data: { 't name': text } },
        })
      );
      const [task] = await fetchTasks();
      const result = validateTaskOverride('t', { name: text }, [task]);
      expect(result.status).toBe('NEEDED');
      expect(result.comparison).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'name', status: 'unverified' })])
      );
    }
  );

  it('preserves raw upstream task fields used by addition comparisons', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              fixture: {
                id: 'fixture',
                name: 'Fixture',
                normalizedName: 'fixture',
                futureField: { enabled: false },
              },
            },
          },
        },
      })
    );
    const [task] = await fetchTasks();
    expect(task).toMatchObject({ normalizedName: 'fixture', futureField: { enabled: false } });
  });

  it('fetchLocaleBundle fetches the requested locale endpoints and builds raw lookups', async () => {
    const fetchMock = mockEndpoints({
      'regular/tasks': {
        data: {
          tasks: { t1: { id: 't1', name: 't1 name', wikiLink: 'https://wiki/T1' } },
          prestige: [{ id: 'p1', name: 'p1 name', prestigeLevel: 1 }],
        },
      },
      'regular/items': { data: { items: { i1: { id: 'i1', name: 'i1 Name' } } } },
      'regular/maps': { data: { maps: { m1: { id: 'm1', name: 'm1 Name' } } } },
      'regular/traders': { data: { tr1: { id: 'tr1', name: 'tr1 Nickname' } } },
      'regular/tasks_de': { data: { 't1 name': 'Neuanfang' } },
      'regular/items_de': { data: { 'i1 Name': 'Rubel' } },
      'regular/maps_de': { data: {} },
      'regular/traders_de': { data: {} },
    });

    const bundle = await fetchLocaleBundle('regular', 'de');

    expect(bundle.locale).toBe('de');
    // Core records stay raw (translation keys as field values, wikiLink inline)
    expect(bundle.tasksById.get('t1')).toEqual({
      id: 't1',
      name: 't1 name',
      wikiLink: 'https://wiki/T1',
    });
    expect(bundle.prestigeById.get('p1')?.prestigeLevel).toBe(1);
    expect(bundle.itemsById.get('i1')?.name).toBe('i1 Name');
    expect(bundle.mapsById.has('m1')).toBe(true);
    expect(bundle.tradersById.has('tr1')).toBe(true);
    // Locale maps come from the _<locale> endpoints
    expect(bundle.tasksLocale['t1 name']).toBe('Neuanfang');
    expect(bundle.itemsLocale['i1 Name']).toBe('Rubel');

    const requested = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(requested).toContain('https://json.tarkov.dev/regular/tasks_de');
    expect(requested).toContain('https://json.tarkov.dev/regular/items_de');
    expect(requested.every((url) => !url.endsWith('_en'))).toBe(true);
  });

  it('fetchLocaleBundle defaults to regular mode and the en locale', async () => {
    const fetchMock = mockEndpoints(baseRoutes('regular'));

    const bundle = await fetchLocaleBundle();

    expect(bundle.locale).toBe('en');
    const requested = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(requested).toContain('https://json.tarkov.dev/regular/tasks_en');
    expect(requested.every((url) => !url.includes('/pve/'))).toBe(true);
  });

  it('findTaskById returns matching task', () => {
    const tasks: TaskData[] = [
      { id: 'task-1', name: 'Task 1' },
      { id: 'task-2', name: 'Task 2' },
    ];

    expect(findTaskById(tasks, 'task-2')).toEqual({ id: 'task-2', name: 'Task 2' });
    expect(findTaskById(tasks, 'missing')).toBeUndefined();
  });

  describe('fetchRawEntities', () => {
    it('indexes a top-level array collection by id (crafts endpoint shape)', async () => {
      mockEndpoints({
        'regular/crafts': {
          data: [
            { id: 'craft-a', station: 's1', level: 1 },
            { id: 'craft-b', station: 's2', level: 2 },
          ],
        },
      });

      const entities = await fetchRawEntities('regular', 'crafts');

      expect(entities.size).toBe(2);
      expect(entities.get('craft-a')).toMatchObject({ id: 'craft-a', level: 1 });
      expect(entities.get('craft-b')).toMatchObject({ id: 'craft-b', level: 2 });
    });

    it('drills into a nested collection when collectionKey is provided', async () => {
      mockEndpoints({
        'regular/items': { data: { items: { 'item-a': { id: 'item-a' } } } },
      });

      const entities = await fetchRawEntities('regular', 'items', 'items');

      expect(entities.size).toBe(1);
      expect(entities.get('item-a')).toBeDefined();
    });

    it('throws when a top-level array is combined with a collectionKey', async () => {
      mockEndpoints({
        'regular/crafts': { data: [{ id: 'craft-a' }] },
      });

      await expect(fetchRawEntities('regular', 'crafts', 'crafts')).rejects.toThrow(
        /collectionKey 'crafts' was provided/
      );
    });

    it('treats the data object itself as the collection when no key is provided', async () => {
      mockEndpoints({
        'regular/traders': { data: { 'trader-a': { id: 'trader-a' } } },
      });

      const entities = await fetchRawEntities('regular', 'traders');

      expect(entities.size).toBe(1);
      expect(entities.get('trader-a')).toBeDefined();
    });

    it('throws when a named collection is missing', async () => {
      mockEndpoints({ 'regular/items': { data: {} } });

      await expect(fetchRawEntities('regular', 'items', 'items')).rejects.toThrow(
        /expected data\.items collection/
      );
    });
  });
});
