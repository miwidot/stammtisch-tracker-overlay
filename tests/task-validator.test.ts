/**
 * Tests for task-validator module
 */

import { describe, it, expect, expectTypeOf } from './test-support.js';
import { comparisonTask, registerTaskComparison } from '../src/lib/task-comparison.js';
import { compareOverlayFields } from '../src/lib/overlay-comparison.js';
import { validateTaskOverride, type TaskOverride, type TaskData } from '../src/lib/index.js';

import { createApiTask } from './task-validator-fixture.js';
describe('validateTaskOverride', () => {
  const apiTasks = [createApiTask()];

  it('keeps absent supplied task values unverified and reports every nested value', () => {
    const result = validateTaskOverride(
      'test-task-id',
      {
        experience: 100,
        finishRewards: { items: [{ item: { id: 'item', name: 'Item' }, count: 2 }] },
      },
      [createApiTask()]
    );
    expect(result.details.find((row) => row.field === 'experience')?.status).toBe('check');
    expect(result.status).toBe('NEEDED');
    expect(result.comparison).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'experience', status: 'unverified' }),
        expect.objectContaining({ field: 'finishRewards.items[0].count', status: 'unverified' }),
      ])
    );
  });

  it.each(['taskRequirements', 'taskRequirementGroups', 'traderRequirements'] as const)(
    'does not retire an empty %s patch when the upstream collection is unavailable',
    (field) => {
      const result = validateTaskOverride('test-task-id', { [field]: [] }, [createApiTask()]);
      expect(result.status).toBe('NEEDED');
      expect(result.details.find((row) => row.field === field)?.status).toBe('check');
    }
  );

  it.each([null, false, 0, 'malformed'])(
    'leaves malformed prerequisite member %s unavailable in a registered comparison snapshot',
    (member) => {
      const raw = { id: 'test-task-id', name: 'task name', taskRequirements: [member] };
      const task = createApiTask({ taskRequirements: [member] } as unknown as Partial<TaskData>);
      registerTaskComparison(task, raw, {
        tasksById: new Map([[raw.id, raw]]),
        itemsById: new Map(),
        questItemsById: new Map(),
        mapsById: new Map(),
        tradersById: new Map(),
        prestigeById: new Map(),
        tasksEn: { 'task name': 'Test Task' },
        itemsEn: {},
        mapsEn: {},
        tradersEn: {},
      });
      const snapshot = comparisonTask(task);
      expectTypeOf(snapshot.name).toEqualTypeOf<string | undefined>();
      expectTypeOf<NonNullable<typeof snapshot.trader>['name']>().toEqualTypeOf<
        string | undefined
      >();
      expectTypeOf<
        NonNullable<NonNullable<typeof snapshot.finishRewards>['items']>[number]['item']
      >().toMatchTypeOf<object | undefined>();
      expectTypeOf<undefined>().toMatchTypeOf<
        NonNullable<NonNullable<typeof snapshot.finishRewards>['items']>[number]['item']
      >();
      expect(snapshot.taskRequirements).toBeUndefined();
      expect(compareOverlayFields({ taskRequirements: [member] }, snapshot)).toContainEqual(
        expect.objectContaining({ field: 'taskRequirements', status: 'unverified' })
      );
    }
  );

  it.each([
    [[[]], [[]]],
    [[[]], []],
    [[], [[]]],
  ])('retains empty OR groups as malformed requirements', (patch, source) => {
    const result = validateTaskOverride('test-task-id', { taskRequirementGroups: patch }, [
      createApiTask({ taskRequirementGroups: source }),
    ]);
    expect(result.status).toBe('NEEDED');
    expect(result.details).toContainEqual(
      expect.objectContaining({
        field: 'taskRequirementGroups',
        status: 'check',
      })
    );
  });

  it('matches member evidence within equivalent OR groups without unrelated candidates', () => {
    const a = { task: { id: 'a', name: 'A' }, provenance: 'first' };
    const b = { task: { id: 'b', name: 'B' } };
    const otherA = { ...a, provenance: 'second' };
    const c = { task: { id: 'c', name: 'C' } };
    const groups = [
      [a, b],
      [otherA, c],
    ];
    const result = validateTaskOverride('test-task-id', { taskRequirementGroups: groups }, [
      createApiTask({
        taskRequirementGroups: [
          [c, otherA],
          [b, a],
        ],
      }),
    ]);
    expect(result.status).toBe('FIXED');
    expect(result.comparison?.every((row) => row.status === 'same')).toBe(true);
  });

  it.each(['taskRequirements', 'taskRequirementGroups', 'traderRequirements'] as const)(
    'keeps malformed %s records unverified even when both sources contain them',
    (field) => {
      const value = field === 'taskRequirementGroups' ? [[null]] : [null];
      const patch = { [field]: value } as unknown as TaskOverride;
      const result = validateTaskOverride('test-task-id', patch, [
        createApiTask(patch as Partial<TaskData>),
      ]);
      expect(result.status).toBe('NEEDED');
      expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'check' }));
    }
  );

  it.each(['taskRequirements', 'taskRequirementGroups'] as const)(
    'retains %s when semantically identical edges contain differing names or unknown fields',
    (field) => {
      const original = { task: { id: 'q', name: 'Right' }, status: ['complete'] };
      const patch = {
        task: { id: 'q', name: 'Wrong' },
        status: ['completed'],
        notes: 'overlay-only',
      };
      const result = validateTaskOverride(
        'test-task-id',
        {
          [field]: field === 'taskRequirements' ? [patch] : [[patch]],
        },
        [createApiTask({ [field]: field === 'taskRequirements' ? [original] : [[original]] })]
      );
      expect(result.status).toBe('NEEDED');
      expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'needed' }));
      expect(result.comparison).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: expect.stringContaining('.task.name'),
            status: 'different',
          }),
          expect.objectContaining({
            field: expect.stringContaining('.notes'),
            status: 'unverified',
          }),
        ])
      );
    }
  );

  it('proves status aliases without ignoring supplied prerequisite names', () => {
    const result = validateTaskOverride(
      'test-task-id',
      {
        taskRequirements: [{ task: { id: 'q', name: 'Right' }, status: ['completed'] }],
      },
      [
        createApiTask({
          taskRequirements: [{ task: { id: 'q', name: 'Right' }, status: ['complete'] }],
        }),
      ]
    );
    expect(result.status).toBe('FIXED');
    expect(result.comparison?.every((row) => row.status === 'same')).toBe(true);
  });

  it('checks trader display and extra values even when merge identities differ', () => {
    const requirement = {
      id: 'native',
      trader: { id: 'trader', name: 'Right' },
      requirementType: 'level' as const,
      compareMethod: '>=' as const,
      value: 1 as const,
    };
    const result = validateTaskOverride(
      'test-task-id',
      {
        traderRequirements: [
          { ...requirement, id: 'overlay.test', trader: { id: 'trader', name: 'Wrong' } },
        ],
      },
      [createApiTask({ traderRequirements: [requirement] })]
    );
    expect(result.status).toBe('NEEDED');
    expect(result.details).toContainEqual(
      expect.objectContaining({ field: 'traderRequirements', status: 'needed' })
    );
  });

  describe('when task not found in API', () => {
    it('returns REMOVED_FROM_API status', () => {
      const override: TaskOverride = { minPlayerLevel: 15 };
      const result = validateTaskOverride('non-existent-id', override, apiTasks);

      expect(result.status).toBe('REMOVED_FROM_API');
      expect(result.stillNeeded).toBe(false);
      expect(result.name).toBe('Unknown');
    });
  });

  describe('when task is marked as disabled', () => {
    it('returns NEEDED status', () => {
      const override: TaskOverride = { disabled: true };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
      expect(result.details.some((d) => d.field === 'disabled' && d.status === 'check')).toBe(true);
    });

    it.each([true, false])('compares an explicitly exposed disabled=%s flag', (disabled) => {
      const task = createApiTask({ disabled });
      const same = validateTaskOverride(task.id, { disabled }, [task]);
      expect(same.details).toContainEqual(
        expect.objectContaining({ field: 'disabled', status: 'fixed' })
      );
      const different = validateTaskOverride(task.id, { disabled: !disabled }, [task]);
      expect(different.stillNeeded).toBe(true);
      expect(different.details).toContainEqual(
        expect.objectContaining({ field: 'disabled', status: 'needed' })
      );
    });

    it('keeps a re-enabling guard unverified when upstream does not expose the flag', () => {
      const result = validateTaskOverride('test-task-id', { disabled: false }, apiTasks);
      expect(result.stillNeeded).toBe(true);
      expect(result.details).toContainEqual(
        expect.objectContaining({
          field: 'disabled',
          status: 'check',
          message: expect.stringContaining('UNVERIFIED'),
        })
      );
    });

    it('compares all remaining fields of a disabled task', () => {
      const result = validateTaskOverride(
        'test-task-id',
        { disabled: true, minPlayerLevel: 10 },
        apiTasks
      );
      expect(result.details).toContainEqual(
        expect.objectContaining({ field: 'minPlayerLevel', status: 'fixed' })
      );
    });
  });

  describe('minPlayerLevel validation', () => {
    it('returns NEEDED when API value differs from override', () => {
      const override: TaskOverride = { minPlayerLevel: 15 };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
      expect(
        result.details.some((d) => d.field === 'minPlayerLevel' && d.status === 'needed')
      ).toBe(true);
    });

    it('returns FIXED when API value matches override', () => {
      const override: TaskOverride = { minPlayerLevel: 10 };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('FIXED');
      expect(result.stillNeeded).toBe(false);
      expect(result.details.some((d) => d.field === 'minPlayerLevel' && d.status === 'fixed')).toBe(
        true
      );
    });
  });

  describe('name validation', () => {
    it('returns NEEDED when API name differs from override', () => {
      const override: TaskOverride = { name: 'Different Name' };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });

    it('returns FIXED when API name matches override', () => {
      const override: TaskOverride = { name: 'Test Task' };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('FIXED');
      expect(result.stillNeeded).toBe(false);
    });
  });

  describe('wikiLink validation', () => {
    it('returns NEEDED when API wikiLink differs from override', () => {
      const override: TaskOverride = { wikiLink: 'https://different.url' };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });
  });

  describe('map validation', () => {
    it('returns NEEDED when task has multiple objective maps and map matches', () => {
      const apiTask = createApiTask({
        map: { id: 'map-a', name: 'Map A' },
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        ],
      });
      const override: TaskOverride = {
        map: { id: 'map-a', name: 'Map A' },
        objectives: {
          'obj-1': {
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        },
      };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'map' && d.status === 'needed')).toBe(true);
    });

    it('returns NEEDED when task has multiple objective maps and map differs', () => {
      const apiTask = createApiTask({
        map: { id: 'map-a', name: 'Map A' },
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        ],
      });
      const override: TaskOverride = {
        map: { id: 'map-c', name: 'Map C' },
        objectives: {
          'obj-1': {
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        },
      };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'map' && d.status === 'needed')).toBe(true);
    });

    it('returns NEEDED when task has multiple objective maps and map is missing', () => {
      const apiTask = createApiTask({
        map: { id: 'map-a', name: 'Map A' },
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        ],
      });
      const override: TaskOverride = {
        objectives: {
          'obj-1': {
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        },
      };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'map' && d.status === 'needed')).toBe(true);
    });

    it('returns NEEDED when task has multiple objective maps and map is null but API map is set', () => {
      const apiTask = createApiTask({
        map: { id: 'map-a', name: 'Map A' },
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        ],
      });
      const override: TaskOverride = {
        map: null,
        objectives: {
          'obj-1': {
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        },
      };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'map' && d.status === 'needed')).toBe(true);
    });

    it('returns FIXED when task has multiple objective maps and map is null with API map null', () => {
      const apiTask = createApiTask({
        map: null,
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        ],
      });
      const override: TaskOverride = {
        map: null,
        objectives: {
          'obj-1': {
            maps: [
              { id: 'map-a', name: 'Map A' },
              { id: 'map-b', name: 'Map B' },
            ],
          },
        },
      };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'map' && d.status === 'fixed')).toBe(true);
    });

    it('treats Night Factory as Factory for multi-map detection', () => {
      const apiTask = createApiTask({
        map: { id: 'factory', name: 'Factory' },
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'factory', name: 'Factory' },
              { id: 'night-factory', name: 'Night Factory' },
            ],
          },
        ],
      });
      const override: TaskOverride = {
        map: { id: 'factory', name: 'Factory' },
      };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'map' && d.status === 'fixed')).toBe(true);
    });

    it('treats Ground Zero 21+ as Ground Zero for multi-map detection', () => {
      const apiTask = createApiTask({
        map: { id: 'gz', name: 'Ground Zero' },
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'gz', name: 'Ground Zero' },
              { id: 'gz-21', name: 'Ground Zero 21+' },
            ],
          },
        ],
      });
      const override: TaskOverride = { map: { id: 'gz', name: 'Ground Zero' } };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'map' && d.status === 'fixed')).toBe(true);
    });
  });

  describe('factionName validation', () => {
    it('returns FIXED when factionName matches API', () => {
      const apiTask = createApiTask({ factionName: 'USEC' });
      const override: TaskOverride = { factionName: 'USEC' };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'factionName' && d.status === 'fixed')).toBe(
        true
      );
    });

    it('returns NEEDED when factionName differs from API', () => {
      const apiTask = createApiTask({ factionName: 'USEC' });
      const override: TaskOverride = { factionName: 'BEAR' };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'factionName' && d.status === 'needed')).toBe(
        true
      );
    });
  });

  describe('requiredPrestige validation', () => {
    it('returns FIXED when requiredPrestige matches API', () => {
      const apiTask = createApiTask({
        requiredPrestige: { id: 'prestige-1', name: 'Prestige 1', prestigeLevel: 1 },
      });
      const override: TaskOverride = {
        requiredPrestige: { id: 'prestige-1', name: 'Prestige 1', prestigeLevel: 1 },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'requiredPrestige' && d.status === 'fixed')
      ).toBe(true);
    });

    it('returns NEEDED when requiredPrestige differs from API', () => {
      const apiTask = createApiTask({
        requiredPrestige: { id: 'prestige-1', name: 'Prestige 1', prestigeLevel: 1 },
      });
      const override: TaskOverride = {
        requiredPrestige: { id: 'prestige-2', name: 'Prestige 2', prestigeLevel: 2 },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'requiredPrestige' && d.status === 'needed')
      ).toBe(true);
    });
  });

  describe('kappaRequired validation', () => {
    it('returns FIXED when kappaRequired matches API', () => {
      const apiTask = createApiTask({ kappaRequired: false });
      const override: TaskOverride = { kappaRequired: false };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'kappaRequired' && d.status === 'fixed')).toBe(
        true
      );
    });

    it('returns NEEDED when kappaRequired differs from API', () => {
      const apiTask = createApiTask({ kappaRequired: true });
      const override: TaskOverride = { kappaRequired: false };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'kappaRequired' && d.status === 'needed')).toBe(
        true
      );
    });
  });

  describe('lightkeeperRequired validation', () => {
    it('returns FIXED when lightkeeperRequired matches API', () => {
      const apiTask = createApiTask({ lightkeeperRequired: false });
      const override: TaskOverride = { lightkeeperRequired: false };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'lightkeeperRequired' && d.status === 'fixed')
      ).toBe(true);
    });

    it('returns NEEDED when lightkeeperRequired differs from API', () => {
      const apiTask = createApiTask({ lightkeeperRequired: false });
      const override: TaskOverride = { lightkeeperRequired: true };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'lightkeeperRequired' && d.status === 'needed')
      ).toBe(true);
    });
  });

  describe('multiple field validation', () => {
    it('returns NEEDED if any field still needs override', () => {
      const override: TaskOverride = {
        minPlayerLevel: 10, // matches API
        name: 'Different Name', // differs from API
      };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });

    it('returns FIXED only if all fields match API', () => {
      const override: TaskOverride = {
        minPlayerLevel: 10,
        name: 'Test Task',
        wikiLink: 'https://wiki.example.com/test',
      };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('FIXED');
      expect(result.stillNeeded).toBe(false);
    });
  });
});
