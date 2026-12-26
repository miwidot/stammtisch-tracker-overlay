/**
 * Tests for task-validator module
 */

import { describe, it, expect } from './test-support.js';

import {
  validateTaskOverride,
  validateAllOverrides,
  categorizeResults,
  type TaskOverride,
  type TaskData,
} from '../src/lib/index.js';

import { createApiTask } from './task-validator-fixture.js';
describe('validateTaskOverride', () => {
  describe.each(['startRewards', 'finishRewards'] as const)('%s merge semantics', (field) => {
    const item = { item: { id: 'item', name: 'Item' }, count: 1 };
    const second = { item: { id: 'second', name: 'Second' }, count: 2 };
    function check(patch: TaskOverride[typeof field], source: TaskData[typeof field]) {
      return validateTaskOverride('test-task-id', { [field]: patch }, [
        createApiTask({ [field]: source }),
      ]);
    }
    it('retains removal of a trader offer unlock', () => {
      const backpack = {
        id: 'backpack-offer',
        item: { id: 'backpack', name: 'Backpack' },
        trader: { id: 'ragman', name: 'Ragman' },
        level: 2,
      };
      const armor = { ...backpack, id: 'armor-offer', item: { id: 'armor', name: 'Armor' } };
      const result = check({ offerUnlock: [backpack] }, { offerUnlock: [backpack, armor] });
      expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'needed' }));
      expect(result.comparison).toContainEqual(
        expect.objectContaining({ field: `${field}.offerUnlock`, status: 'different' })
      );
    });
    it('retains an explicit empty replacement', () => {
      const result = check({ items: [] }, { items: [item] });
      expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'needed' }));
      expect(result.comparison).toContainEqual(
        expect.objectContaining({ field, status: 'different' })
      );
    });
    it('checks omitted sibling categories using the reward block’s merge rule', () => {
      const result = check(
        { items: [item] },
        { items: [item], traderUnlock: [{ id: 'trader', name: 'Trader' }] }
      );
      const sibling = expect.objectContaining({ field: `${field}.traderUnlock` });
      if (field === 'startRewards') {
        expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'needed' }));
        expect(result.comparison).toContainEqual(
          expect.objectContaining({ field: `${field}.traderUnlock`, status: 'different' })
        );
      } else {
        expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'fixed' }));
        expect(result.comparison).not.toContainEqual(sibling);
      }
    });
    it('allows reordering and extra upstream reference metadata', () => {
      const result = check(
        { items: [second, item] },
        { items: [{ ...item, item: { ...item.item, shortName: 'I' } }, second], traderUnlock: [] }
      );
      expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'fixed' }));
      expect(result.comparison).toContainEqual(expect.objectContaining({ field, status: 'same' }));
    });
    it('leaves unavailable upstream rewards unverified', () => {
      const result = check({ items: [] }, undefined);
      expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'check' }));
      expect(result.comparison).toContainEqual(
        expect.objectContaining({ field, status: 'unverified' })
      );
    });
    it('marks a removal fixed only once upstream has the same collection', () => {
      const result = check({ items: [item] }, { items: [item] });
      expect(result.details).toContainEqual(expect.objectContaining({ field, status: 'fixed' }));
    });
  });

  describe('startRewards validation', () => {
    it('returns NEEDED when override removes an API start reward', () => {
      const apiTask = createApiTask({
        startRewards: {
          items: [
            { item: { id: 'rub', name: 'Roubles' }, count: 5000 },
            { item: { id: 'ammo', name: 'Ammo' }, count: 20 },
          ],
        },
      });
      const override: TaskOverride = {
        startRewards: {
          items: [{ item: { id: 'rub', name: 'Roubles' }, count: 5000 }],
        },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'startRewards' && d.status === 'needed')).toBe(
        true
      );
    });

    it('returns FIXED when startRewards matches API', () => {
      const apiTask = createApiTask({
        startRewards: {
          items: [{ item: { id: 'item-1', name: 'Item One' }, count: 2 }],
        },
      });
      const override: TaskOverride = {
        startRewards: {
          items: [{ item: { id: 'item-1', name: 'Item One' }, count: 2 }],
        },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'startRewards' && d.status === 'fixed')).toBe(
        true
      );
    });

    it('returns NEEDED when startRewards differs from API', () => {
      const apiTask = createApiTask({
        startRewards: {
          items: [{ item: { id: 'item-1', name: 'Item One' }, count: 2 }],
        },
      });
      const override: TaskOverride = {
        startRewards: {
          items: [{ item: { id: 'item-1', name: 'Item One' }, count: 3 }],
        },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'startRewards' && d.status === 'needed')).toBe(
        true
      );
    });
  });

  describe('experience validation', () => {
    it('returns FIXED when experience matches API', () => {
      const apiTask = createApiTask({ experience: 12000 });
      const override: TaskOverride = { experience: 12000 };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'experience' && d.status === 'fixed')).toBe(
        true
      );
    });

    it('returns NEEDED when experience differs from API', () => {
      const apiTask = createApiTask({ experience: 12000 });
      const override: TaskOverride = { experience: 13000 };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'experience' && d.status === 'needed')).toBe(
        true
      );
    });
  });

  describe('finishRewards validation', () => {
    it('returns NEEDED when override removes an API finish reward', () => {
      const apiTask = createApiTask({
        finishRewards: {
          items: [
            { item: { id: 'rub', name: 'Roubles' }, count: 500000 },
            { item: { id: 'ammo', name: 'Ammo' }, count: 20 },
          ],
        },
      });
      const override: TaskOverride = {
        finishRewards: {
          items: [{ item: { id: 'rub', name: 'Roubles' }, count: 500000 }],
        },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'finishRewards' && d.status === 'needed')).toBe(
        true
      );
    });

    it('returns NEEDED when finishRewards differs from API', () => {
      const apiTask = createApiTask({
        finishRewards: {
          items: [{ item: { id: 'rub', name: 'Roubles' }, count: 500000 }],
        },
      });
      const override: TaskOverride = {
        finishRewards: {
          items: [{ item: { id: 'rub', name: 'Roubles' }, count: 750000 }],
        },
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'finishRewards' && d.status === 'needed')).toBe(
        true
      );
    });
  });
});
describe('validateAllOverrides', () => {
  it('validates multiple overrides and returns array of results', () => {
    const apiTasks: TaskData[] = [
      { id: 'task-1', name: 'Task 1', minPlayerLevel: 5 },
      { id: 'task-2', name: 'Task 2', minPlayerLevel: 10 },
    ];

    const overrides: Record<string, TaskOverride> = {
      'task-1': { minPlayerLevel: 5 }, // matches
      'task-2': { minPlayerLevel: 15 }, // differs
    };

    const results = validateAllOverrides(overrides, apiTasks);

    expect(results).toHaveLength(2);
    expect(results.find((r) => r.id === 'task-1')?.status).toBe('FIXED');
    expect(results.find((r) => r.id === 'task-2')?.status).toBe('NEEDED');
  });
});

describe('categorizeResults', () => {
  it('categorizes results into stillNeeded, fixed, and removedFromApi', () => {
    const results = [
      {
        id: '1',
        name: 'Task 1',
        status: 'NEEDED' as const,
        stillNeeded: true,
        details: [],
      },
      {
        id: '2',
        name: 'Task 2',
        status: 'FIXED' as const,
        stillNeeded: false,
        details: [],
      },
      {
        id: '3',
        name: 'Task 3',
        status: 'REMOVED_FROM_API' as const,
        stillNeeded: false,
        details: [],
      },
      {
        id: '4',
        name: 'Task 4',
        status: 'NEEDED' as const,
        stillNeeded: true,
        details: [],
      },
    ];

    const categorized = categorizeResults(results);

    expect(categorized.stillNeeded).toHaveLength(2);
    expect(categorized.fixed).toHaveLength(1);
    expect(categorized.removedFromApi).toHaveLength(1);
  });
});

it('refuses to classify an unhandled task field as fixed upstream', () => {
  expect(() =>
    validateTaskOverride('task', { futureField: 1 } as never, [{ id: 'task', name: 'Task' }])
  ).toThrow('futureField');
});
