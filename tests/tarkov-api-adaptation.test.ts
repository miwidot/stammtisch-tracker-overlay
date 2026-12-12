/**
 * Tests for the json.tarkov.dev adapter (tarkov-api module)
 */

import { afterEach, describe, expect, it, vi } from './test-support.js';
import { comparisonTask, registerTaskComparison } from '../src/lib/task-comparison.js';
import { compareOverlayFields } from '../src/lib/overlay-comparison.js';
import { fetchTasks, type TaskData } from '../src/lib/index.js';
import { mockEndpoints, baseRoutes } from './tarkov-api-fixture.js';
describe('tarkov-api (json.tarkov.dev adapter)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('resolves task name and objective description from the _en map', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                wikiLink: 'https://wiki/T1',
                objectives: [{ id: 'o1', type: 'visit', description: 'o1' }],
              },
            },
          },
        },
        'regular/tasks_en': {
          data: { 't1 name': 'The First Task', o1: 'Visit the place' },
        },
      })
    );

    const tasks = await fetchTasks();

    expect(tasks).toHaveLength(1);
    expect(tasks[0].name).toBe('The First Task');
    expect(tasks[0].objectives?.[0].description).toBe('Visit the place');
  });

  it('keeps untranslated display fallbacks unavailable in comparison snapshots', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t: {
                id: 't',
                name: 't name',
                trader: 'r',
                map: 'm',
                taskRequirements: [{ id: 'req', task: 'previous', status: ['complete'] }],
                objectives: [
                  {
                    id: 'o',
                    type: 'item',
                    description: 'o',
                    items: ['i'],
                    maps: ['m'],
                    usingWeaponMods: [['i']],
                  },
                ],
                finishRewards: { items: [{ item: 'i', count: 1 }] },
              },
              previous: { id: 'previous', name: 'previous name' },
            },
          },
        },
        'regular/items': {
          data: { items: { i: { id: 'i', name: 'i Name', shortName: 'i ShortName' } } },
        },
        'regular/maps': { data: { maps: { m: { id: 'm', name: 'm Name' } } } },
        'regular/traders': { data: { r: { id: 'r', name: 'r Name' } } },
      })
    );
    const task = (await fetchTasks()).find((entry) => entry.id === 't')!;
    const serialized = JSON.stringify(task);
    const comparison = comparisonTask(task);
    expect(task.name).toBe('t name');
    expect(task.objectives?.[0].description).toBe('o');
    expect(task.objectives?.[0].items?.[0].name).toBe('i Name');
    expect(comparison.name).toBeUndefined();
    expect(comparison.trader?.name).toBeUndefined();
    expect(comparison.map?.name).toBeUndefined();
    expect(comparison.taskRequirements?.[0].task?.name).toBeUndefined();
    expect(comparison.objectives?.[0].description).toBeUndefined();
    expect(comparison.objectives?.[0].items?.[0].name).toBeUndefined();
    expect(comparison.objectives?.[0].items?.[0].shortName).toBeUndefined();
    expect(comparison.objectives?.[0].usingWeaponMods?.[0][0].name).toBeUndefined();
    expect(comparison.finishRewards?.items?.[0].item?.name).toBeUndefined();
    const details = compareOverlayFields(
      {
        name: 't name',
        objectives: { o: { description: 'o', items: [{ id: 'i', name: 'Actual item' }] } },
      },
      comparison
    );
    expect(details.find((entry) => entry.field === 'name')?.status).toBe('unverified');
    expect(details.find((entry) => entry.field === 'objectives.o.description')?.status).toBe(
      'unverified'
    );
    expect(details.find((entry) => entry.field === 'objectives.o.items[0].name')?.status).toBe(
      'unverified'
    );
    expect(JSON.stringify(task)).toBe(serialized);
    expect(comparison).not.toBe(task);
    expect(comparison.objectives).not.toBe(task.objectives);
  });

  it('compares known English text through the correct reference dictionaries and inline sources', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t: {
                id: 't',
                name: 't name',
                map: 'shared',
                trader: 'r',
                requiredPrestige: 'p',
                objectives: [
                  {
                    id: 'o',
                    type: 'item',
                    description: 'o',
                    items: ['shared', { id: 'inline', name: 'inline Name' }],
                    maps: ['shared'],
                  },
                ],
              },
            },
            prestige: [{ id: 'p', name: 'p name', prestigeLevel: 1 }],
          },
        },
        'regular/tasks_en': { data: { 't name': 'Task', o: 'Objective', 'p name': 'Prestige' } },
        'regular/items': {
          data: {
            items: { shared: { id: 'shared', name: 'item Name', shortName: 'item ShortName' } },
          },
        },
        'regular/items_en': {
          data: { 'item Name': 'Item', 'item ShortName': 'I', 'inline Name': 'Inline item' },
        },
        'regular/maps': { data: { maps: { shared: { id: 'shared', name: 'map Name' } } } },
        'regular/maps_en': { data: { 'map Name': 'Map' } },
        'regular/traders': { data: { r: { id: 'r', name: 'r Name' } } },
        'regular/traders_en': { data: { 'r Name': 'Trader' } },
      })
    );
    const task = (await fetchTasks())[0];
    const comparison = comparisonTask(task);
    expect(comparison.name).toBe('Task');
    expect(comparison.map?.name).toBe('Map');
    expect(comparison.trader?.name).toBe('Trader');
    expect(comparison.requiredPrestige?.name).toBe('Prestige');
    expect(comparison.objectives?.[0].description).toBe('Objective');
    expect(comparison.objectives?.[0].items?.[0].name).toBe('Item');
    expect(comparison.objectives?.[0].items?.[0].shortName).toBe('I');
    expect(comparison.objectives?.[0].items?.[1].name).toBe('Inline item');
    expect(
      compareOverlayFields(
        {
          name: 'Task',
          trader: { id: 'r', name: 'Trader' },
          objectives: { o: { description: 'Objective', maps: [{ id: 'shared', name: 'Map' }] } },
        },
        comparison
      ).every((entry) => entry.status === 'same')
    ).toBe(true);
  });

  it('does not use inherited translation entries as comparison evidence', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': { data: { tasks: { t: { id: 't', name: 'toString' } } } },
      })
    );
    expect(comparisonTask((await fetchTasks())[0]).name).toBeUndefined();
  });

  it('leaves unregistered task fixtures available without introducing serialized metadata', () => {
    const task = { id: 't', name: 'Known task' } as TaskData;
    expect(comparisonTask(task)).toBe(task);
    expect(Object.keys(task)).toEqual(['id', 'name']);
  });

  it('rejects inherited string translations in registered comparison contexts', () => {
    const task = { id: 't', name: 'Untrusted name' } as TaskData;
    const raw = { id: 't', name: 't name' };
    registerTaskComparison(task, raw, {
      tasksById: new Map([['t', raw]]),
      itemsById: new Map(),
      questItemsById: new Map(),
      mapsById: new Map(),
      tradersById: new Map(),
      prestigeById: new Map(),
      tasksEn: Object.create({ 't name': 'Untrusted name' }),
      itemsEn: {},
      mapsEn: {},
      tradersEn: {},
    });
    expect(comparisonTask(task).name).toBeUndefined();
  });

  it.each([
    [
      'reward items',
      { finishRewards: { items: [null] } },
      { finishRewards: { items: [] } },
      'finishRewards.items',
    ],
    [
      'reward standing',
      { finishRewards: { traderStanding: [null] } },
      { finishRewards: { traderStanding: [] } },
      'finishRewards.traderStanding',
    ],
    [
      'reward offers',
      { finishRewards: { offerUnlock: [null] } },
      { finishRewards: { offerUnlock: [] } },
      'finishRewards.offerUnlock',
    ],
    [
      'reward trader unlock',
      { finishRewards: { traderUnlock: [null] } },
      { finishRewards: { traderUnlock: [] } },
      'finishRewards.traderUnlock',
    ],
    [
      'reward map unlock',
      { finishRewards: { locationUnlock: [null] } },
      { finishRewards: { locationUnlock: [] } },
      'finishRewards.locationUnlock',
    ],
    [
      'objective items',
      { objectives: [{ id: 'o', type: 'item', items: [null] }] },
      { objectives: { o: { items: [] } } },
      'objectives.o.items',
    ],
    [
      'objective maps',
      { objectives: [{ id: 'o', type: 'visit', maps: [null] }] },
      { objectives: { o: { maps: [] } } },
      'objectives.o.maps',
    ],
    [
      'objective matrix',
      { objectives: [{ id: 'o', type: 'item', wearing: [[null]] }] },
      { objectives: { o: { wearing: [] } } },
      'objectives.o.wearing',
    ],
    [
      'requirement group',
      { taskRequirementGroups: [null] },
      { taskRequirementGroups: [[]] },
      'taskRequirementGroups[0]',
    ],
    [
      'partial rewards',
      { finishRewards: { items: [null, { item: 'i', count: 1 }] } },
      { finishRewards: { items: [{ item: { id: 'i' }, count: 1 }] } },
      'finishRewards.items',
    ],
    [
      'partial references',
      { objectives: [{ id: 'o', type: 'item', items: [null, 'i'] }] },
      { objectives: { o: { items: [{ id: 'i' }] } } },
      'objectives.o.items',
    ],
    [
      'partial matrix group',
      { objectives: [{ id: 'o', type: 'item', wearing: [[null, 'i']] }] },
      { objectives: { o: { wearing: [[{ id: 'i' }]] } } },
      'objectives.o.wearing[0]',
    ],
    [
      'malformed reference identity',
      { objectives: [{ id: 'o', type: 'item', items: [{}] }] },
      { objectives: { o: { items: [{ id: '' }] } } },
      'objectives.o.items[0]',
    ],
    [
      'manufactured requirement record',
      { otherRequirements: [null] },
      { otherRequirements: [{ id: 'malformed-requirement', type: 'malformed' }] },
      'otherRequirements[0]',
    ],
  ])(
    'does not compare filtered %s as a complete source collection',
    async (_name, raw, patch, field) => {
      mockEndpoints(
        baseRoutes('regular', {
          'regular/tasks': { data: { tasks: { t: { id: 't', name: 't name', ...raw } } } },
        })
      );
      const task = (await fetchTasks())[0];
      const details = compareOverlayFields(patch, comparisonTask(task));
      expect(details.find((entry) => entry.field === field)?.status).toBe('unverified');
      expect(details.every((entry) => entry.status === 'same')).toBe(false);
    }
  );

  it('retains explicit empty arrays and intentional singleton reference normalization', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t: {
                id: 't',
                name: 't name',
                finishRewards: { items: [], traderUnlock: 'r', locationUnlock: 'm' },
                objectives: [{ id: 'o', type: 'item', wearing: ['i'], items: [] }],
              },
            },
          },
        },
      })
    );
    const task = (await fetchTasks())[0];
    const details = compareOverlayFields(
      {
        finishRewards: { items: [], traderUnlock: [{ id: 'r' }], locationUnlock: [{ id: 'm' }] },
        objectives: { o: { wearing: [[{ id: 'i' }]], items: [] } },
      },
      comparisonTask(task)
    );
    expect(details.every((entry) => entry.status === 'same')).toBe(true);
  });

  it('drops unsafe object keys while adapting tasks and rewards', async () => {
    const unsafeTask = JSON.parse(
      '{"id":"t1","name":"t1 name","__proto__":"remote","constructor":"remote","prototype":"remote","startRewards":{"__proto__":"remote","constructor":"remote","prototype":"remote"}}'
    );
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': { data: { tasks: { t1: unsafeTask } } },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
      })
    );

    const [task] = await fetchTasks();

    expect(Object.hasOwn(task, '__proto__')).toBe(false);
    expect(Object.hasOwn(task, 'constructor')).toBe(false);
    expect(Object.hasOwn(task, 'prototype')).toBe(false);
    expect(Object.hasOwn(task.startRewards ?? {}, '__proto__')).toBe(false);
    expect(Object.hasOwn(task.startRewards ?? {}, 'constructor')).toBe(false);
    expect(Object.hasOwn(task.startRewards ?? {}, 'prototype')).toBe(false);
  });

  it('expands item id refs to {id,name,shortName} and preserves nested matrices', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                objectives: [
                  {
                    id: 'o1',
                    type: 'shoot',
                    description: 'o1',
                    usingWeapon: ['w1'],
                    usingWeaponMods: [['m1'], ['m2']],
                  },
                ],
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'T1', o1: 'Kill' } },
        'regular/items': {
          data: {
            items: {
              w1: { id: 'w1', name: 'w1 name', shortName: 'w1 short' },
              m1: { id: 'm1', name: 'm1 name', shortName: 'm1 short' },
              m2: { id: 'm2', name: 'm2 name', shortName: 'm2 short' },
            },
          },
        },
        'regular/items_en': {
          data: {
            'w1 name': 'Weapon One',
            'w1 short': 'W1',
            'm1 name': 'Mod One',
            'm1 short': 'M1',
            'm2 name': 'Mod Two',
            'm2 short': 'M2',
          },
        },
      })
    );

    const tasks = await fetchTasks();
    const objective = tasks[0].objectives?.[0];

    expect(objective?.usingWeapon).toEqual([{ id: 'w1', name: 'Weapon One', shortName: 'W1' }]);
    expect(objective?.usingWeaponMods).toEqual([
      [{ id: 'm1', name: 'Mod One', shortName: 'M1' }],
      [{ id: 'm2', name: 'Mod Two', shortName: 'M2' }],
    ]);
  });

  it('resolves map refs and keeps map: null intact', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              mapped: { id: 'mapped', name: 'mapped name', map: 'map1' },
              nomap: { id: 'nomap', name: 'nomap name', map: null },
            },
          },
        },
        'regular/tasks_en': { data: { 'mapped name': 'Mapped', 'nomap name': 'NoMap' } },
        'regular/maps': { data: { maps: { map1: { id: 'map1', name: 'map1 name' } } } },
        'regular/maps_en': { data: { 'map1 name': 'Customs' } },
      })
    );

    const tasks = await fetchTasks();
    const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));

    expect(byId.mapped.map).toEqual({ id: 'map1', name: 'Customs' });
    expect(byId.nomap.map).toBeNull();
  });

  it('omits map when the field is absent (not forced to null)', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: { tasks: { t1: { id: 't1', name: 't1 name' } } },
        },
        'regular/tasks_en': { data: { 't1 name': 'T1' } },
      })
    );

    const tasks = await fetchTasks();

    expect('map' in tasks[0]).toBe(false);
  });

  it('resolves trader refs in requirements and reward standings', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                traderRequirements: [
                  {
                    id: 'req-1',
                    requirementType: 'level',
                    compareMethod: '>=',
                    value: 2,
                    trader: 'tr1',
                  },
                ],
                finishRewards: {
                  traderStanding: [{ trader: 'tr1', standing: 0.05 }],
                  items: [{ item: 'i1', count: 3 }],
                },
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'T1' } },
        'regular/traders': { data: { tr1: { id: 'tr1', name: 'tr1 name' } } },
        'regular/traders_en': { data: { 'tr1 name': 'Prapor' } },
        'regular/items': {
          data: { items: { i1: { id: 'i1', name: 'i1 name', shortName: 'i1s' } } },
        },
        'regular/items_en': { data: { 'i1 name': 'Bandage', i1s: 'Band' } },
      })
    );

    const tasks = await fetchTasks();
    const task = tasks[0];

    expect(task.traderRequirements?.[0]).toEqual({
      id: 'req-1',
      requirementType: 'level',
      compareMethod: '>=',
      value: 2,
      trader: { id: 'tr1', name: 'Prapor' },
    });
    expect(task.finishRewards?.traderStanding?.[0].trader).toEqual({ id: 'tr1', name: 'Prapor' });
    expect(task.finishRewards?.items?.[0].item).toEqual({
      id: 'i1',
      name: 'Bandage',
      shortName: 'Band',
    });
  });
});
