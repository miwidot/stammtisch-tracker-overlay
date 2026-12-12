/**
 * Tests for the json.tarkov.dev adapter (tarkov-api module)
 */

import { afterEach, describe, expect, it, vi } from './test-support.js';

import {
  deriveTaskUnlockDefinition,
  evaluateTaskUnlock,
  fetchTasks,
  fetchTasksWithRequirementCounts,
  fetchModeAccessData,
} from '../src/lib/index.js';
import { mockEndpoints, baseRoutes } from './tarkov-api-fixture.js';
describe('tarkov-api (json.tarkov.dev adapter)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('adapts task unlock metadata, key requirements, and trader unlock rewards', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                trader: 'tr1',
                availableDelaySecondsMin: 10,
                availableDelaySecondsMax: 20,
                otherRequirements: [
                  { id: 'dialogue-1', type: 'dialogue', traders: ['tr1'] },
                  {
                    id: 'condition-1',
                    type: 'globalVariable',
                    variableId: 'variable-1',
                    compareMethod: '>=',
                    value: 3,
                  },
                ],
                neededKeys: [{ map: 'map1', keys: ['key1'] }],
                finishRewards: {
                  traderUnlock: ['tr2'],
                  traderDialogueUnlock: ['tr1'],
                  locationUnlock: ['map1'],
                },
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
        'regular/maps': { data: { maps: { map1: { id: 'map1', name: 'map1 name' } } } },
        'regular/maps_en': { data: { 'map1 name': 'Customs' } },
        'regular/items': {
          data: { items: { key1: { id: 'key1', name: 'key1 name' } } },
        },
        'regular/items_en': { data: { 'key1 name': 'Customs Office Key' } },
        'regular/traders': {
          data: {
            tr1: { id: 'tr1', name: 'tr1 name' },
            tr2: { id: 'tr2', name: 'tr2 name' },
          },
        },
        'regular/traders_en': { data: { 'tr1 name': 'Prapor', 'tr2 name': 'Ref' } },
      })
    );

    const [task] = await fetchTasks();

    expect(task.trader).toEqual({ id: 'tr1', name: 'Prapor' });
    expect(task.otherRequirements).toEqual([
      { id: 'dialogue-1', type: 'dialogue', traders: [{ id: 'tr1', name: 'Prapor' }] },
      {
        id: 'condition-1',
        type: 'globalVariable',
        variableId: 'variable-1',
        compareMethod: '>=',
        value: 3,
      },
    ]);
    expect(task.neededKeys).toEqual([
      { map: { id: 'map1', name: 'Customs' }, keys: [{ id: 'key1', name: 'Customs Office Key' }] },
    ]);
    expect(task.availableDelaySecondsMin).toBe(10);
    expect(task.availableDelaySecondsMax).toBe(20);
    expect(task.finishRewards?.traderUnlock).toEqual([{ id: 'tr2', name: 'Ref' }]);
    expect(task.finishRewards?.traderDialogueUnlock).toEqual([{ id: 'tr1', name: 'Prapor' }]);
    expect(task.finishRewards?.locationUnlock).toEqual([{ id: 'map1', name: 'Customs' }]);
  });

  it('preserves malformed hidden requirements so evaluation can fail closed', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                otherRequirements: [
                  null,
                  { id: 'dialogue-1', type: 'dialogue', traders: [] },
                  { id: 'dialogue-2', type: 'dialogue', traders: ['missing-trader'] },
                ],
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
      })
    );

    const [task] = await fetchTasks();

    expect(task.otherRequirements).toEqual([
      { id: 'malformed-requirement', type: 'malformed' },
      { id: 'dialogue-1', type: 'dialogue', traders: [] },
      {
        id: 'dialogue-2',
        type: 'dialogue',
        traders: [{ id: '', name: 'Unknown trader' }],
      },
    ]);
  });

  it('preserves malformed requirement containers for fail-closed evaluation', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                taskRequirements: {},
                taskRequirementGroups: {},
                traderRequirements: {},
                otherRequirements: {},
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
      })
    );

    const [task] = await fetchTasks();

    expect(task.taskRequirements).toEqual([{}]);
    expect(task.taskRequirementGroups).toEqual([[]]);
    expect(task.traderRequirements).toHaveLength(1);
    expect(task.otherRequirements).toEqual([{ id: 'malformed-requirement', type: 'malformed' }]);
    const definition = deriveTaskUnlockDefinition(task);
    expect(
      evaluateTaskUnlock(task, definition, {
        traderUnlocked: {},
        mapAccess: {},
      }).status
    ).toBe('unknown');
  });

  it('fetchModeAccessData keeps map entry rules and trader level thresholds', async () => {
    mockEndpoints(
      baseRoutes('pve', {
        'pve/maps': {
          data: {
            maps: {
              map1: {
                id: 'map1',
                name: 'map1 name',
                minPlayerLevel: 5,
                maxPlayerLevel: 20,
                accessKeys: ['key1'],
                accessKeysMinPlayerLevel: 10,
              },
            },
          },
        },
        'pve/maps_en': { data: { 'map1 name': 'Ground Zero' } },
        'pve/traders': {
          data: {
            tr1: {
              id: 'tr1',
              name: 'tr1 name',
              levels: [
                {
                  level: 2,
                  requiredPlayerLevel: 6,
                  requiredReputation: 0.7,
                  requiredCommerce: 0,
                },
              ],
            },
          },
        },
        'pve/traders_en': { data: { 'tr1 name': 'Prapor' } },
      })
    );

    await expect(fetchModeAccessData('pve')).resolves.toEqual({
      maps: {
        map1: {
          id: 'map1',
          name: 'Ground Zero',
          minPlayerLevel: 5,
          maxPlayerLevel: 20,
          accessKeys: ['key1'],
          accessKeysMinPlayerLevel: 10,
        },
      },
      traders: {
        tr1: {
          id: 'tr1',
          name: 'Prapor',
          levels: [
            {
              level: 2,
              requiredPlayerLevel: 6,
              requiredReputation: 0.7,
              requiredCommerce: 0,
            },
          ],
        },
      },
    });
  });

  it('generates stable, distinct ids for id-less trader requirements', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              '657315e1dccd301f1301416a': {
                id: '657315e1dccd301f1301416a',
                name: 'task name',
                traderRequirements: [
                  {
                    requirementType: 'level',
                    compareMethod: '>=',
                    value: 2,
                    trader: '54cb50c76803fa8b248b4571',
                  },
                  {
                    requirementType: 'reputation',
                    compareMethod: '>=',
                    value: 1,
                    trader: '579dc571d53a0658a154fbec',
                  },
                  {
                    requirementType: 'level',
                    compareMethod: '>=',
                    value: 2,
                    trader: '54cb50c76803fa8b248b4571',
                  },
                  {
                    requirementType: 'level',
                    compareMethod: '>=',
                    value: 2,
                    trader: '54cb50c76803fa8b248b4571',
                  },
                ],
              },
            },
          },
        },
        'regular/tasks_en': { data: { 'task name': 'Task' } },
        'regular/traders': {
          data: {
            '54cb50c76803fa8b248b4571': {
              id: '54cb50c76803fa8b248b4571',
              name: 'prapor name',
            },
            '579dc571d53a0658a154fbec': {
              id: '579dc571d53a0658a154fbec',
              name: 'fence name',
            },
          },
        },
        'regular/traders_en': { data: { 'prapor name': 'Prapor', 'fence name': 'Fence' } },
      })
    );

    const [task] = await fetchTasks();

    expect(task.traderRequirements?.map((requirement) => requirement.id)).toEqual([
      'overlay.657315e1dccd301f1301416a.54cb50c76803fa8b248b4571.level.>=.2',
      'overlay.657315e1dccd301f1301416a.579dc571d53a0658a154fbec.reputation.>=.1',
      'overlay.657315e1dccd301f1301416a.54cb50c76803fa8b248b4571.level.>=.2.occurrence.2',
      'overlay.657315e1dccd301f1301416a.54cb50c76803fa8b248b4571.level.>=.2.occurrence.3',
    ]);
  });

  it('resolves requiredPrestige from the prestige array', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: { id: 't1', name: 't1 name', requiredPrestige: 'p1' },
              t2: {
                id: 't2',
                name: 't2 name',
                requiredPrestige: { name: 'inline prestige', prestigeLevel: 3 },
              },
            },
            prestige: [{ id: 'p1', name: 'p1 name', prestigeLevel: 2 }],
          },
        },
        'regular/tasks_en': {
          data: {
            't1 name': 'New Beginning',
            'p1 name': 'Prestige 2',
            'inline prestige': 'Prestige 3',
          },
        },
      })
    );

    const tasks = await fetchTasks();

    expect(tasks[0].requiredPrestige).toEqual({
      id: 'p1',
      name: 'Prestige 2',
      prestigeLevel: 2,
    });
    expect(tasks[1].requiredPrestige).toEqual({
      name: 'Prestige 3',
      prestigeLevel: 3,
    });
  });

  it('preserves an unresolved requiredPrestige as an invalid requirement', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: { id: 't1', name: 't1 name', requiredPrestige: 'missing-prestige' },
              t2: { id: 't2', name: 't2 name', requiredPrestige: 'broken-prestige' },
            },
            prestige: [{ id: 'broken-prestige', name: 'broken name' }],
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One', 't2 name': 'Task Two' } },
      })
    );

    const tasks = await fetchTasks();

    expect(tasks[0]?.requiredPrestige).toEqual({
      id: 'missing-prestige',
      name: 'missing-prestige',
      prestigeLevel: -1,
    });
    expect(tasks[1]?.requiredPrestige).toEqual({
      id: 'broken-prestige',
      name: 'broken name',
      prestigeLevel: -1,
    });
  });

  it('preserves malformed task gates so availability evaluation fails closed', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                trader: 'missing-trader',
                map: 'missing-map',
                minPlayerLevel: '10',
                factionName: { value: 'USEC' },
                lightkeeperRequired: 'false',
                availableDelaySecondsMin: '10',
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
      })
    );

    const [task] = await fetchTasks();
    expect(Number.isNaN(task.minPlayerLevel)).toBe(true);
    expect(task.factionName).toBeNull();
    expect(task.lightkeeperRequired).toBeNull();
    expect(Number.isNaN(task.availableDelaySecondsMin)).toBe(true);

    const definition = deriveTaskUnlockDefinition(task);
    expect(
      evaluateTaskUnlock(task, definition, {
        playerLevel: 100,
        faction: 'USEC',
        traderUnlocked: { 'missing-trader': true },
        mapAccess: { 'missing-map': true },
        nowSeconds: 100,
        taskAvailableSince: { t1: 0 },
      }).status
    ).toBe('unknown');
  });

  it('fails closed when the only malformed task gate is the availability delay', async () => {
    const task = { trader: 'tr1', map: 'map1' };

    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              malformed: { ...task, id: 'malformed', availableDelaySecondsMin: '10' },
              valid: { ...task, id: 'valid', availableDelaySecondsMin: 10 },
            },
          },
        },
        'regular/traders': { data: { tr1: { id: 'tr1', name: 'tr1 name' } } },
        'regular/traders_en': { data: { 'tr1 name': 'Prapor' } },
        'regular/maps': { data: { maps: { map1: { id: 'map1', name: 'map1 name' } } } },
        'regular/maps_en': { data: { 'map1 name': 'Customs' } },
      })
    );

    const state = {
      traderUnlocked: { tr1: true },
      mapAccess: { map1: true },
      nowSeconds: 100,
      taskAvailableSince: { malformed: 0, valid: 0 },
    };
    const [malformed, valid] = await fetchTasks();
    const evaluate = (entry: typeof malformed) =>
      evaluateTaskUnlock(entry, deriveTaskUnlockDefinition(entry), state);
    const result = evaluate(malformed);
    expect(result.status).toBe('unknown');
    expect(result.unknown.map(({ condition, state }) => [condition.type, state])).toEqual([
      ['availabilityTiming', 'unknown'],
    ]);
    expect(evaluate(valid).status).toBe('available');
  });

  it('rejects malformed and duplicate upstream task records', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': { data: { tasks: { t1: { id: 't1', name: 'Task' }, missing: {} } } },
      })
    );
    await expect(fetchTasks()).rejects.toThrow(/task 'missing' has no id/);

    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              first: { id: 'duplicate', name: 'First' },
              second: { id: 'duplicate', name: 'Second' },
            },
          },
        },
      })
    );
    await expect(fetchTasks()).rejects.toThrow(/duplicate task id 'duplicate'/);
  });

  it('rejects duplicate map and trader IDs instead of silently taking the last record', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/maps': {
          data: {
            maps: {
              first: { id: 'duplicate-map', name: 'First' },
              second: { id: 'duplicate-map', name: 'Second' },
            },
          },
        },
      })
    );
    await expect(fetchModeAccessData('regular')).rejects.toThrow(
      "Duplicate regular/maps id 'duplicate-map'"
    );

    mockEndpoints(
      baseRoutes('regular', {
        'regular/traders': {
          data: {
            first: { id: 'duplicate-trader', name: 'First' },
            second: { id: 'duplicate-trader', name: 'Second' },
          },
        },
      })
    );
    await expect(fetchModeAccessData('regular')).rejects.toThrow(
      "Duplicate regular/traders id 'duplicate-trader'"
    );
  });

  it('resolves taskRequirements task refs', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              prereq: { id: 'prereq', name: 'prereq name' },
              t1: {
                id: 't1',
                name: 't1 name',
                taskRequirements: [{ task: 'prereq', status: ['complete'] }],
                taskRequirementGroups: [[{ task: 'prereq', status: ['active'] }]],
              },
            },
          },
        },
        'regular/tasks_en': { data: { 'prereq name': 'Debut', 't1 name': 'Shootout' } },
      })
    );

    const tasks = await fetchTasks();
    const t1 = tasks.find((t) => t.id === 't1');

    expect(t1?.taskRequirements?.[0]).toEqual({
      task: { id: 'prereq', name: 'Debut' },
      status: ['complete'],
    });
    expect(t1?.taskRequirementGroups).toEqual([
      [{ task: { id: 'prereq', name: 'Debut' }, status: ['active'] }],
    ]);
  });

  it('falls back to the raw key when a name has no translation', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: { tasks: { t1: { id: 't1', name: 't1 name' } } },
        },
        'regular/tasks_en': { data: {} },
      })
    );

    const tasks = await fetchTasks();

    expect(tasks[0].name).toBe('t1 name');
  });

  it('reports raw missing trader-requirement IDs before adapter normalization', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                traderRequirements: [{ requirementType: 'level', value: 2 }],
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
      })
    );

    const snapshot = await fetchTasksWithRequirementCounts();

    expect(snapshot.traderRequirementIds).toEqual({ total: 1, missing: 1 });
    expect(snapshot.tasks[0]?.traderRequirements?.[0]?.id).toMatch(/^overlay\.t1\./);
  });

  it('treats a blank upstream trader-requirement ID as absent when adapting', async () => {
    mockEndpoints(
      baseRoutes('regular', {
        'regular/tasks': {
          data: {
            tasks: {
              t1: {
                id: 't1',
                name: 't1 name',
                traderRequirements: [
                  { id: '   ', requirementType: 'level', compareMethod: '>=', value: 2 },
                ],
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
      })
    );

    const snapshot = await fetchTasksWithRequirementCounts();

    // The diagnostic and the adapter must agree: a whitespace-only ID carries no
    // merge identity, so it is counted as missing AND replaced with a synthetic
    // overlay ID rather than being passed through verbatim.
    expect(snapshot.traderRequirementIds).toEqual({ total: 1, missing: 1 });
    expect(snapshot.tasks[0]?.traderRequirements?.[0]?.id).toBe('overlay.t1..level.>=.2');
  });

  it('synthesizes an ID for a nested non-string upstream ID and counts it missing', async () => {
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
                    id: { id: 'upstream-id' },
                    requirementType: 'level',
                    compareMethod: '>=',
                    value: 2,
                  },
                ],
              },
            },
          },
        },
        'regular/tasks_en': { data: { 't1 name': 'Task One' } },
      })
    );

    const snapshot = await fetchTasksWithRequirementCounts();

    // Upstream's contract is a string id. A nested record is not an identity, so
    // the adapter must fall back to a synthetic ID and the diagnostic must report
    // the entry as missing - neither side may claim the nested value as an ID.
    expect(snapshot.traderRequirementIds).toEqual({ total: 1, missing: 1 });
    expect(snapshot.tasks[0]?.traderRequirements?.[0]?.id).toBe('overlay.t1..level.>=.2');
  });
});
