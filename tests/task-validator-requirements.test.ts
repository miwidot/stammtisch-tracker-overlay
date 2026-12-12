/**
 * Tests for task-validator module
 */

import { describe, it, expect } from './test-support.js';

import { validateTaskOverride, type TaskOverride } from '../src/lib/index.js';

import { createApiTask } from './task-validator-fixture.js';
describe('validateTaskOverride', () => {
  const apiTasks = [createApiTask()];
  describe('taskRequirements validation', () => {
    it('returns NEEDED when API has no requirements but override does', () => {
      const override: TaskOverride = {
        taskRequirements: [{ task: { id: 'prereq-1', name: 'Prereq Task' } }],
      };
      const result = validateTaskOverride('test-task-id', override, apiTasks);

      expect(result.status).toBe('NEEDED');
      expect(result.stillNeeded).toBe(true);
    });

    it('preserves accepted and active status semantics when comparing requirements', () => {
      const apiTask = createApiTask({
        taskRequirements: [
          { task: { id: 'prereq-1', name: 'Prereq Task' }, status: ['accepted'] },
          { task: { id: 'prereq-2', name: 'Completed Task' }, status: ['completed'] },
          { task: { id: 'prereq-3', name: 'Active Task' }, status: ['active'] },
        ],
      });
      const override: TaskOverride = {
        taskRequirements: [
          { task: { id: 'prereq-1', name: 'Prereq Task' }, status: ['active'] },
          { task: { id: 'prereq-2', name: 'Completed Task' } },
          { task: { id: 'prereq-3', name: 'Active Task' }, status: ['active'] },
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'taskRequirements' && d.status === 'fixed')
      ).toBe(true);
    });

    it.each([
      ['availableForStart', 'active'],
      ['availableForFinish', 'active'],
      ['availableAfter', 'active'],
      ['failedRestartable', 'failed'],
      ['markedFailed', 'failed'],
      ['expired', 'failed'],
    ])('keeps %s distinct from %s in flat requirements and groups', (apiStatus, overrideStatus) => {
      const apiRequirement = { task: { id: 'prereq-1', name: 'Task' }, status: [apiStatus] };
      const overrideRequirement = {
        task: { id: 'prereq-1', name: 'Task' },
        status: [overrideStatus],
      };
      for (const field of ['taskRequirements', 'taskRequirementGroups'] as const) {
        const result = validateTaskOverride(
          'test-task-id',
          {
            [field]: field === 'taskRequirements' ? [overrideRequirement] : [[overrideRequirement]],
          },
          [
            createApiTask({
              [field]: field === 'taskRequirements' ? [apiRequirement] : [[apiRequirement]],
            }),
          ]
        );
        expect(result.status).toBe('NEEDED');
        expect(result.details.find((detail) => detail.field === field)?.status).toBe('needed');
      }
    });

    it.each([
      ['accepted', 'active'],
      ['started', 'active'],
      ['success', 'complete'],
      ['completed', 'complete'],
      ['fail', 'failed'],
      ['marked_as_failed', 'markedFailed'],
    ])('recognizes the canonical alias %s as %s', (alias, canonical) => {
      const result = validateTaskOverride(
        'test-task-id',
        {
          taskRequirements: [{ task: { id: 'prereq-1', name: 'Task' }, status: [alias] }],
        },
        [
          createApiTask({
            taskRequirements: [{ task: { id: 'prereq-1', name: 'Task' }, status: [canonical] }],
          }),
        ]
      );
      expect(result.status).toBe('FIXED');
    });

    it.each([
      [4, 'complete'],
      [2, 'active'],
      [5, 'failed'],
    ])('rejects capture code %s in API requirement statuses', (code, canonical) => {
      const task = { id: 'prereq-1', name: 'Task' };
      const malformed = { task, status: [code] };
      const correction = { task, status: [canonical] };
      for (const field of ['taskRequirements', 'taskRequirementGroups'] as const) {
        const result = validateTaskOverride(
          'test-task-id',
          { [field]: field === 'taskRequirements' ? [correction] : [[correction]] },
          [
            createApiTask({
              [field]: field === 'taskRequirements' ? [malformed] : [[malformed]],
            } as never),
          ]
        );
        expect(result.status).toBe('NEEDED');
        expect(result.details.find((detail) => detail.field === field)?.status).toBe('check');
      }
    });

    it('compares unordered status sets without combining separate AND gates', () => {
      const task = { id: 'prereq-1', name: 'Task' };
      const api = createApiTask({ taskRequirements: [{ task, status: ['complete', 'active'] }] });
      expect(
        validateTaskOverride(
          'test-task-id',
          {
            taskRequirements: [{ task, status: ['accepted', 'completed', 'accepted'] }],
          },
          [api]
        ).status
      ).toBe('FIXED');
      expect(
        validateTaskOverride(
          'test-task-id',
          {
            taskRequirements: [
              { task, status: ['complete'] },
              { task, status: ['active'] },
            ],
          },
          [api]
        ).status
      ).toBe('NEEDED');
    });

    it('reports an omitted active prerequisite as still needed', () => {
      const apiTask = createApiTask({
        taskRequirements: [{ task: { id: 'prereq-1', name: 'Prereq Task' }, status: ['active'] }],
      });
      const override: TaskOverride = {
        taskRequirements: [{ task: { id: 'prereq-1', name: 'Prereq Task' } }],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.status).toBe('NEEDED');
      expect(
        result.details.some((d) => d.field === 'taskRequirements' && d.status === 'needed')
      ).toBe(true);
    });

    it('normalizes status aliases while retaining groups whose supplied names differ', () => {
      const apiTask = createApiTask({
        taskRequirementGroups: [
          [{ task: { id: 'prereq-1', name: 'API name' }, status: ['accepted'] }],
        ],
      });
      const override: TaskOverride = {
        taskRequirementGroups: [
          [{ task: { id: 'prereq-1', name: 'Translated name' }, status: ['active'] }],
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some(
          (detail) => detail.field === 'taskRequirementGroups' && detail.status === 'needed'
        )
      ).toBe(true);
    });

    it('treats duplicate members in an OR group as equivalent', () => {
      const apiTask = createApiTask({
        taskRequirementGroups: [
          [
            { task: { id: 'prereq-1', name: 'First task' } },
            { task: { id: 'prereq-2', name: 'Second task' } },
          ],
        ],
      });
      const override: TaskOverride = {
        taskRequirementGroups: [
          [
            { task: { id: 'prereq-1', name: 'First task' } },
            { task: { id: 'prereq-1', name: 'First task' } },
            { task: { id: 'prereq-2', name: 'Second task' } },
          ],
        ],
      };

      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some(
          (detail) => detail.field === 'taskRequirementGroups' && detail.status === 'fixed'
        )
      ).toBe(true);
    });

    it('treats duplicate equivalent groups as equivalent', () => {
      const group = [{ task: { id: 'prereq-1', name: 'Prereq Task' } }];
      const apiTask = createApiTask({ taskRequirementGroups: [group, group] });
      const result = validateTaskOverride('test-task-id', { taskRequirementGroups: [group] }, [
        apiTask,
      ]);

      expect(result.status).toBe('FIXED');
      expect(
        result.details.some(
          (detail) => detail.field === 'taskRequirementGroups' && detail.status === 'fixed'
        )
      ).toBe(true);

      const reverseResult = validateTaskOverride(
        'test-task-id',
        { taskRequirementGroups: [group, group] },
        [createApiTask({ taskRequirementGroups: [group] })]
      );

      expect(reverseResult.status).toBe('FIXED');
    });
  });

  describe('taskRequirementGroups validation', () => {
    it('returns NEEDED when requirement groups differ from the API', () => {
      const apiTask = createApiTask({
        taskRequirementGroups: [[{ task: { id: 'prereq-1', name: 'Prereq Task' } }]],
      });
      const override: TaskOverride = {
        taskRequirementGroups: [[{ task: { id: 'prereq-2', name: 'Other Task' } }]],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.status).toBe('NEEDED');
      expect(
        result.details.some(
          (detail) => detail.field === 'taskRequirementGroups' && detail.status === 'needed'
        )
      ).toBe(true);
    });

    it('reports an empty override as needed when it clears API groups', () => {
      const apiTask = createApiTask({
        taskRequirementGroups: [[{ task: { id: 'prereq-1', name: 'Prereq Task' } }]],
      });
      const result = validateTaskOverride('test-task-id', { taskRequirementGroups: [] }, [apiTask]);

      expect(result.status).toBe('NEEDED');
      expect(
        result.details.some(
          (detail) => detail.field === 'taskRequirementGroups' && detail.status === 'needed'
        )
      ).toBe(true);
    });

    it('accepts an empty override when API groups are already empty', () => {
      const result = validateTaskOverride(
        'test-task-id',
        { taskRequirementGroups: [] },
        apiTasks.map((task) => ({ ...task, taskRequirementGroups: [] }))
      );

      expect(result.details.some((detail) => detail.field === 'taskRequirementGroups')).toBe(false);
    });
  });

  describe('traderRequirements validation', () => {
    it('returns FIXED when traderRequirements matches API semantically', () => {
      const apiTask = createApiTask({
        traderRequirements: [
          {
            id: '6a5672392ee61bd094c49e28',
            requirementType: 'level',
            compareMethod: '>=',
            value: 2,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      });
      const override: TaskOverride = {
        traderRequirements: [
          {
            id: 'overlay.abc.54cb50c76803fa8b248b4571.level.>=.2',
            requirementType: 'level',
            compareMethod: '>=',
            value: 2,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'traderRequirements' && d.status === 'fixed')
      ).toBe(true);
    });

    it('returns NEEDED when requirementType differs despite matching trader+value (Fence LL1 vs rep >= 1)', () => {
      const apiTask = createApiTask({
        traderRequirements: [
          {
            id: '66dace4d03b34844877a50fc',
            requirementType: 'reputation',
            compareMethod: '>=',
            value: 1,
            trader: { id: '579dc571d53a0658a154fbec', name: 'Fence' },
          },
        ],
      });
      const override: TaskOverride = {
        traderRequirements: [
          {
            id: 'overlay.abc.579dc571d53a0658a154fbec.level.>=.1',
            requirementType: 'level',
            compareMethod: '>=',
            value: 1,
            trader: { id: '579dc571d53a0658a154fbec', name: 'Fence' },
          },
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'traderRequirements' && d.status === 'needed')
      ).toBe(true);
    });

    it('returns NEEDED when the value differs from API', () => {
      const apiTask = createApiTask({
        traderRequirements: [
          {
            id: '6a70899e66497c811decb758',
            requirementType: 'level',
            compareMethod: '>=',
            value: 3,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      });
      const override: TaskOverride = {
        traderRequirements: [
          {
            id: '6a70899e66497c811decb758',
            requirementType: 'level',
            compareMethod: '>=',
            value: 4,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'traderRequirements' && d.status === 'needed')
      ).toBe(true);
    });

    it('returns NEEDED when a matching override omits an API requirement', () => {
      const apiTask = createApiTask({
        traderRequirements: [
          {
            id: '6a5672392ee61bd094c49e28',
            requirementType: 'level',
            compareMethod: '>=',
            value: 2,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
          {
            id: '66dace4d03b34844877a50fc',
            requirementType: 'reputation',
            compareMethod: '>=',
            value: 1,
            trader: { id: '579dc571d53a0658a154fbec', name: 'Fence' },
          },
        ],
      });
      const override: TaskOverride = {
        traderRequirements: [
          {
            id: '6a5672392ee61bd094c49e28',
            requirementType: 'level',
            compareMethod: '>=',
            value: 2,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);
      const detail = result.details.find((d) => d.field === 'traderRequirements');

      expect(detail?.status).toBe('needed');
      expect(detail?.message).toContain(
        'override omits 1 API requirement(s) (Fence reputation >= 1)'
      );
    });

    it('returns NEEDED when an empty override clears non-empty API requirements', () => {
      const apiTask = createApiTask({
        traderRequirements: [
          {
            id: '6a5672392ee61bd094c49e28',
            requirementType: 'level',
            compareMethod: '>=',
            value: 2,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      });
      const override: TaskOverride = { traderRequirements: [] };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'traderRequirements' && d.status === 'needed')
      ).toBe(true);
    });

    // Upstream currently ships an id on every trader requirement (361/361 across
    // regular, pve and pvp-season). Should it ever omit one, the override is
    // still redundant by value: its own id (synthetic or stale upstream) cannot
    // address an id-less upstream entry, so patch-by-id would append a duplicate
    // requirement rather than correct anything. FIXED (i.e. "remove it") is the
    // correct guidance; flipping to NEEDED would ask maintainers to keep an
    // override that duplicates the requirement for consumers.
    it('returns FIXED when the API requirement omits its id but matches semantically', () => {
      const apiTask = createApiTask({
        traderRequirements: [
          {
            id: '',
            requirementType: 'level',
            compareMethod: '>=',
            value: 2,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      });
      const override: TaskOverride = {
        traderRequirements: [
          {
            id: 'overlay.657315e1dccd301f1301416a.54cb50c76803fa8b248b4571.level.>=.2',
            requirementType: 'level',
            compareMethod: '>=',
            value: 2,
            trader: { id: '54cb50c76803fa8b248b4571', name: 'Prapor' },
          },
        ],
      };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(
        result.details.some((d) => d.field === 'traderRequirements' && d.status === 'fixed')
      ).toBe(true);
    });

    it('returns no detail when both API and override requirements are empty', () => {
      const apiTask = createApiTask({ traderRequirements: [] });
      const override: TaskOverride = { traderRequirements: [] };
      const result = validateTaskOverride('test-task-id', override, [apiTask]);

      expect(result.details.some((d) => d.field === 'traderRequirements')).toBe(false);
    });
  });
});
