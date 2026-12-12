/**
 * Tests for task-validator module
 */

import { describe, it, expect } from './test-support.js';

import { validateTaskOverride, type TaskOverride, type TaskData } from '../src/lib/index.js';

import { createApiTask } from './task-validator-fixture.js';
describe('validateTaskOverride', () => {
  describe('objectives validation', () => {
    it('retains an objective patch when duplicate item identities make comparison unverified', () => {
      const items = [
        { id: 'item', name: 'Item' },
        { id: 'item', name: 'Item' },
      ];
      const result = validateTaskOverride(
        'test-task-id',
        {
          objectives: { o: { items } },
        },
        [createApiTask({ objectives: [{ id: 'o', type: 'item', items }] })]
      );
      expect(result.comparison).toContainEqual(
        expect.objectContaining({
          field: 'objectives.o.items',
          status: 'unverified',
        })
      );
      expect(result.details).toContainEqual(
        expect.objectContaining({
          field: 'objective:o:items',
          status: 'check',
        })
      );
      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });

    const apiTaskWithObjectives = createApiTask({
      objectives: [
        { id: 'obj-1', count: 5 },
        { id: 'obj-2', count: 10 },
      ],
    });

    it('returns NEEDED when objective count differs', () => {
      const override: TaskOverride = {
        objectives: { 'obj-1': { count: 8 } },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTaskWithObjectives]);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });

    it('returns FIXED when objective count matches', () => {
      const override: TaskOverride = {
        objectives: { 'obj-1': { count: 5 } },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTaskWithObjectives]);

      expect(result.status).toBe('FIXED');
      expect(result.stillNeeded).toBe(false);
    });

    it('returns check status when objective not found in API', () => {
      const override: TaskOverride = {
        objectives: { 'non-existent-obj': { count: 5 } },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTaskWithObjectives]);

      expect(result.stillNeeded).toBe(true);
      expect(result.details.some((d) => d.status === 'check')).toBe(true);
    });

    it('treats objective map arrays as exact comparisons', () => {
      const apiTask = createApiTask({
        objectives: [
          {
            id: 'obj-1',
            maps: [
              { id: 'customs', name: 'Customs' },
              { id: 'woods', name: 'Woods' },
            ],
          },
        ],
      });
      const override: TaskOverride = {
        objectives: {
          'obj-1': {
            maps: [{ id: 'woods', name: 'Woods' }],
          },
        },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some(
          (d) =>
            d.field === 'objective:obj-1:maps' &&
            d.status === 'needed' &&
            d.message.includes('VERIFY CORRECTION EVIDENCE')
        )
      ).toBe(true);
    });
  });

  describe('objectivesRemove validation', () => {
    const extract = { id: '5a68764c86f77474c4269f3c', description: 'Survive and extract' };

    it('keeps a removal while upstream still serves the objective', () => {
      const apiTask = createApiTask({ objectives: [extract] });
      const result = validateTaskOverride('test-task-id', { objectivesRemove: [extract.id] }, [
        apiTask,
      ]);

      expect(result.status).toBe('NEEDED');
      expect(result.details).toEqual([
        expect.objectContaining({ field: `objectivesRemove:${extract.id}`, status: 'needed' }),
      ]);
    });

    it('reports a removal as redundant once upstream drops the objective', () => {
      const apiTask = createApiTask({ objectives: [{ id: 'other', description: 'Other' }] });
      const result = validateTaskOverride('test-task-id', { objectivesRemove: [extract.id] }, [
        apiTask,
      ]);

      expect(result.status).toBe('FIXED');
      expect(result.details[0]).toMatchObject({ status: 'fixed' });
      expect(result.details[0].message).toContain('NO LONGER IN API');
    });

    it('cannot judge a removal without a valid upstream objective collection', () => {
      // A sparse list could hide the removed objective in a hole.
      const sparse = [, extract] as unknown as TaskData['objectives'];
      for (const objectives of [undefined, sparse]) {
        const apiTask = createApiTask({ objectives });
        const result = validateTaskOverride(
          'test-task-id',
          { objectivesRemove: ['b'.repeat(24)] },
          [apiTask]
        );

        expect(result.status).toBe('NEEDED');
        expect(result.details[0]).toMatchObject({ status: 'check' });
      }
    });

    it('flags an objective that is both patched and removed', () => {
      const apiTask = createApiTask({ objectives: [extract] });
      const result = validateTaskOverride(
        'test-task-id',
        { objectives: { [extract.id]: { count: 2 } }, objectivesRemove: [extract.id] },
        [apiTask]
      );

      expect(
        result.details.find((d) => d.field === `objectivesRemove:${extract.id}:conflict`)
      ).toMatchObject({ status: 'check' });
    });

    it('flags a removed objective re-added under objectivesAdd instead of calling it stale', () => {
      const apiTask = createApiTask({ objectives: [extract] });
      const result = validateTaskOverride(
        'test-task-id',
        {
          objectivesRemove: [extract.id],
          objectivesAdd: [{ id: extract.id, description: 'Replacement' }],
        },
        [apiTask]
      );

      expect(result.details.some((d) => d.status === 'fixed')).toBe(false);
      expect(
        result.details.find((d) => d.field === `objectivesRemove:${extract.id}:conflict`)?.message
      ).toContain('re-added');
    });
  });

  describe('objectivesAdd validation', () => {
    it('returns FIXED when an added objective appears in API (by ID)', () => {
      const apiTask = createApiTask({
        objectives: [{ id: 'new-obj-id', description: 'Some description' }],
      });
      const override: TaskOverride = {
        objectivesAdd: [{ id: 'new-obj-id', description: 'Some description' }],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.status).toBe('FIXED');
      expect(result.stillNeeded).toBe(false);
      expect(
        result.details.some((d) => d.status === 'fixed' && d.message.includes('NOW IN API'))
      ).toBe(true);
    });

    it('requires review for an added objective matched only by description', () => {
      const apiTask = createApiTask({
        objectives: [{ id: 'api-id', description: 'Unique Description' }],
      });
      const override: TaskOverride = {
        objectivesAdd: [{ id: 'manual-id', description: 'Unique Description' }],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });

    it('returns NEEDED when added objective is not in API', () => {
      const apiTask = createApiTask({ objectives: [] });
      const override: TaskOverride = {
        objectivesAdd: [{ id: 'manual-id', description: 'Not in API' }],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });

    it('accepts name-only items in objectivesAdd', () => {
      const apiTask = createApiTask({ objectives: [] });
      const override: TaskOverride = {
        objectivesAdd: [
          {
            id: 'manual-obj',
            description: 'Find items',
            items: [{ name: 'Item Without ID' }, { id: 'item-2', name: 'Item With ID' }],
          },
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });
  });
});
it.each([undefined, null, {}, [{}], [{ id: '' }], [{ id: 'o' }, { id: 'o' }]])(
  'does not infer added-objective absence from an unavailable list: %s',
  (objectives) => {
    const result = validateTaskOverride(
      'task',
      {
        objectivesAdd: [{ id: 'added', description: 'New objective' }],
      },
      [{ id: 'task', name: 'Task', objectives } as TaskData]
    );
    expect(result.details).toContainEqual(
      expect.objectContaining({
        field: 'objectivesAdd:added',
        status: 'check',
        message: expect.stringContaining('UNVERIFIED'),
      })
    );
  }
);

it('compares adopted objective addition values against the real objective record', () => {
  const result = validateTaskOverride(
    'task',
    { objectivesAdd: [{ id: 'objective', description: 'Changed', count: 2 }] },
    [
      {
        id: 'task',
        name: 'Task',
        objectives: [{ id: 'objective', description: 'Original', count: 1 }],
      } as TaskData,
    ]
  );
  expect(result.status).toBe('NEEDED');
  expect(result.details).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'objectivesAdd:objective', status: 'fixed' }),
      expect.objectContaining({ field: 'objectivesAdd:objective:count', status: 'needed' }),
    ])
  );
  expect(result.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'objectivesAdd[0].count',
        status: 'different',
        upstreamValue: 1,
      }),
    ])
  );
});

it('treats description-only objective matches as candidates rather than identity adoption', () => {
  const result = validateTaskOverride(
    'task',
    { objectivesAdd: [{ id: 'new', description: 'Same text' }] },
    [
      {
        id: 'task',
        name: 'Task',
        objectives: [{ id: 'old', description: 'Same text' }],
      } as TaskData,
    ]
  );
  expect(result.status).toBe('NEEDED');
  expect(result.details.some((row) => row.status === 'fixed')).toBe(false);
  expect(result.comparison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'objectivesAdd[0].id',
        status: 'different',
        upstreamValue: 'old',
      }),
    ])
  );
});
