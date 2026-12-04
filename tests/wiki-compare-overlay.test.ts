/**
 * Tests for wiki-compare overlay loading and the shared compare helpers.
 *
 * The overlay filter previously read only src/overrides/tasks.json5, so
 * discrepancies already corrected in a mode-specific file were reported as
 * new. That noise is why the regular-mode experience regression stayed hidden.
 */

import { describe, it, expect, vi } from './test-support.js';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'path';
import {
  taskOverlayFiles,
  loadDivergentFieldKeys,
  loadSuppressedFields,
  loadTaskRequirementOverrides,
  buildNextTaskMap,
  nextTaskKey,
} from '../scripts/wiki-compare/overlay.js';
import { compareSubset, valuesEqual, formatValue } from '../src/lib/index.js';

const base = join('src', 'overrides', 'tasks.json5');
const regularFile = join('src', 'overrides', 'modes', 'regular', 'tasks.json5');
const pveFile = join('src', 'overrides', 'modes', 'pve', 'tasks.json5');
const seasonalFile = join('src', 'overrides', 'modes', 'pvp-season', 'tasks.json5');

describe('taskOverlayFiles', () => {
  it('includes the base override file', () => {
    expect(taskOverlayFiles().some((f) => f.endsWith(base))).toBe(true);
  });

  it('includes both mode files in the default "both" scope', () => {
    const files = taskOverlayFiles('both');
    expect(files.some((f) => f.endsWith(regularFile))).toBe(true);
    expect(files.some((f) => f.endsWith(pveFile))).toBe(true);
  });

  it('excludes the pvp-season file from the "both" scope', () => {
    // The wiki comparison only fetches regular + pve, and its suppression keys
    // are not mode-qualified, so a seasonal override must not enter the merged
    // scope where it could mask a real regular/pve discrepancy.
    const files = taskOverlayFiles('both');
    expect(files.some((f) => f.endsWith(seasonalFile))).toBe(false);
  });

  it('still loads the pvp-season file when scoped explicitly', () => {
    const files = taskOverlayFiles('pvp-season');
    expect(files.some((f) => f.endsWith(seasonalFile))).toBe(true);
    expect(files.some((f) => f.endsWith(regularFile))).toBe(false);
    expect(files.some((f) => f.endsWith(pveFile))).toBe(false);
  });

  it('scopes to base + the requested mode only', () => {
    const regular = taskOverlayFiles('regular');
    expect(regular.some((f) => f.endsWith(regularFile))).toBe(true);
    expect(regular.some((f) => f.endsWith(pveFile))).toBe(false);

    const pve = taskOverlayFiles('pve');
    expect(pve.some((f) => f.endsWith(pveFile))).toBe(true);
    expect(pve.some((f) => f.endsWith(regularFile))).toBe(false);
  });
});

describe('loadSuppressedFields', () => {
  // Vacate the Premises' objective count correction lives only in the REGULAR
  // mode file, which is what makes it a valid fixture for mode scoping.
  const REGULAR_ONLY_COUNT_KEY = '67d03be712fb5f8fd2096332:objectives.count';

  it('suppresses fields corrected in mode-specific files, not just the base file', () => {
    // Default scope reads base + every mode file, so the key must be suppressed.
    const { suppressed } = loadSuppressedFields();
    expect(suppressed.has(REGULAR_ONLY_COUNT_KEY)).toBe(true);
  });

  it('does not let a regular-mode correction suppress when scoped to pve', () => {
    // The regression this guards against: a correction present only in the
    // regular file must not mask a pve comparison.
    const { suppressed } = loadSuppressedFields('pve');
    expect(suppressed.has(REGULAR_ONLY_COUNT_KEY)).toBe(false);
  });

  it('still suppresses the regular correction under regular scope', () => {
    const { suppressed } = loadSuppressedFields('regular');
    expect(suppressed.has(REGULAR_ONLY_COUNT_KEY)).toBe(true);
  });

  // Without these keys, `wiki:compare --all` would re-report every loyalty and
  // faction gate the overlay already corrects (160 loyalty blocks and 20+
  // faction entries) as a fresh wiki/API discrepancy.
  it('suppresses traderRequirements corrected by the overlay', () => {
    const { suppressed } = loadSuppressedFields();
    // Pyramid Scheme - Skier LL3 gate.
    expect(suppressed.has('6572e876dc0d635f633a5714:traderRequirements')).toBe(true);
    // Reserve Expert - Ragman LL3.
    expect(suppressed.has('608974af4b05530f55550c21:traderRequirements')).toBe(true);
  });

  it('suppresses factionName corrected by the overlay', () => {
    const { suppressed } = loadSuppressedFields();
    // Never Too Late To Learn - wiki says USEC-only, upstream serves Any.
    expect(suppressed.has('67af4c17f4f1fb58a907f8f6:factionName')).toBe(true);
  });

  it('does not suppress a task-wide report for ID-keyed trader patches', () => {
    const original = fs.readFileSync;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((
      file: unknown,
      ...args: unknown[]
    ) => {
      if (String(file).endsWith(base))
        return JSON.stringify({ fixture: { traderRequirements: { requirementId: { value: 3 } } } });
      return (original as (...values: unknown[]) => unknown)(file, ...args);
    }) as typeof fs.readFileSync);
    syncBuiltinESMExports();
    try {
      expect(loadSuppressedFields().suppressed.has('fixture:traderRequirements')).toBe(false);
      expect(spy).toHaveBeenCalledWith(expect.stringContaining(base), 'utf-8');
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it('does not suppress Scav karma for a loyalty-only override', () => {
    // Pyramid Scheme corrects Skier loyalty, not Fence reputation.
    const { suppressed } = loadSuppressedFields();
    expect(suppressed.has('6572e876dc0d635f633a5714:scavKarma')).toBe(false);
  });
});

describe('loadDivergentFieldKeys', () => {
  const keys = loadDivergentFieldKeys();

  it('returns taskId:field keys for registered divergences', () => {
    expect(keys.has('67d03be712fb5f8fd2096332:objective[67d03be712fb5f8fd2096334].count')).toBe(
      true
    );
  });

  it('excludes converged entries, which need no elevation', () => {
    // Dandies is recorded as converged.
    expect(keys.has('65734c186dc1e402c80dc19e:experience')).toBe(false);
  });
});

describe('shared compare helpers', () => {
  it('ignores array ordering', () => {
    expect(valuesEqual([1, 2, 3], [3, 2, 1])).toBe(true);
  });

  it('ignores object key ordering', () => {
    expect(valuesEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
  });

  it('treats a subset object override as satisfied', () => {
    expect(compareSubset({ a: 1 }, { a: 1, b: 2 })).toBe(true);
  });

  it('does not treat a differing value as satisfied', () => {
    expect(compareSubset({ a: 1 }, { a: 2 })).toBe(false);
  });

  it('matches arrays as a subset only when asked', () => {
    expect(compareSubset([{ a: 1 }], [{ a: 1 }, { a: 2 }])).toBe(false);
    expect(compareSubset([{ a: 1 }], [{ a: 1 }, { a: 2 }], { arrayMode: 'subset' })).toBe(true);
  });

  it('subset matching backtracks past a bad greedy pick (overlapping candidates)', () => {
    // Override [{a:1}, {a:1,b:2}] against API [{a:1,b:2}, {a:1}]: a greedy
    // first-match binds {a:1}->{a:1,b:2}, then {a:1,b:2} can't match {a:1}.
    // A correct distinct assignment exists, so this must be true.
    expect(
      compareSubset([{ a: 1 }, { a: 1, b: 2 }], [{ a: 1, b: 2 }, { a: 1 }], { arrayMode: 'subset' })
    ).toBe(true);
  });

  it('subset matching rejects when no distinct assignment exists', () => {
    expect(compareSubset([{ a: 1 }, { a: 1 }], [{ a: 1 }], { arrayMode: 'subset' })).toBe(false);
  });

  it('subset matching finds an assignment that requires reshuffling (augmenting path)', () => {
    // {a:1} and {b:2} both also match {a:1,b:2}; only a reshuffle yields a full
    // distinct assignment: {a:1}->[1], {b:2}->[2], {a:1,b:2}->[0].
    expect(
      compareSubset([{ a: 1 }, { b: 2 }, { a: 1, b: 2 }], [{ a: 1, b: 2 }, { a: 1 }, { b: 2 }], {
        arrayMode: 'subset',
      })
    ).toBe(true);
  });

  it('treats reordered mixed-type arrays as equal (type-tagged sort keys)', () => {
    expect(valuesEqual([1, '1', true], [true, '1', 1])).toBe(true);
    // The number 1 and the string '1' must remain distinguishable.
    expect(valuesEqual([1, 1], ['1', '1'])).toBe(false);
  });

  it('distinguishes null from undefined when formatting', () => {
    expect(formatValue(null)).toBe('null');
    expect(formatValue(undefined)).toBe('undefined');
  });
});

describe('loadTaskRequirementOverrides (mode-aware)', () => {
  // Building Foundations uses the API prerequisite in regular and a mode-specific override in PvE.
  const BUILDING_FOUNDATIONS = '673f629c5b555b53460cf827';
  const foundationEdge = (
    reqs: ReturnType<typeof loadTaskRequirementOverrides>,
    mode: 'regular' | 'pve'
  ) =>
    reqs
      .get(mode)
      ?.get(BUILDING_FOUNDATIONS)
      ?.find((req) => /A Helping Hand/.test(req?.task?.name ?? ''));

  it('keeps each mode on its own resolved requirement set', () => {
    const overrides = loadTaskRequirementOverrides('both');
    expect([...overrides.keys()]).toEqual(['regular', 'pve']);

    const regular = foundationEdge(overrides, 'regular');
    const pve = foundationEdge(overrides, 'pve');
    expect(regular).toBeUndefined();
    expect(pve?.task?.name).toBe('A Helping Hand');
    expect(pve?.status).toEqual(['complete']);
  });

  it('does not leak a mode-specific override into the other mode', () => {
    const overrides = loadTaskRequirementOverrides('both');
    const regularNames = (overrides.get('regular')?.get(BUILDING_FOUNDATIONS) ?? []).map(
      (r) => r?.task?.name
    );
    expect(regularNames).not.toContain('A Helping Hand');
  });

  it('scopes a single mode to that mode only', () => {
    const regularOnly = loadTaskRequirementOverrides('regular');
    expect([...regularOnly.keys()]).toEqual(['regular']);
    expect(regularOnly.get('regular')?.has(BUILDING_FOUNDATIONS)).toBe(false);
  });
});

describe('buildNextTaskMap', () => {
  it('attributes unlocks using each task entry\u2019s own game mode', () => {
    // Under the default "both" scope every task entry carries its mode, so a
    // divergent prerequisite must not be applied across modes: that would report
    // Building Foundations as unlocked by A Helping Hand in regular as well.
    const overrides = loadTaskRequirementOverrides('both');
    const SWIFT_RETRIBUTION = '6745fcded0fbbc74ca0f721d';
    const A_HELPING_HAND = '6752f6d83038f7df520c83e8';
    const taskRequirements = [
      { task: { id: SWIFT_RETRIBUTION, name: 'Swift Retribution' }, status: ['complete'] },
    ];
    const tasks = [
      {
        id: '673f629c5b555b53460cf827',
        name: 'Building Foundations',
        gameModes: ['regular'],
        taskRequirements,
      },
      {
        id: '673f629c5b555b53460cf827',
        name: 'Building Foundations',
        gameModes: ['pve'],
        taskRequirements,
      },
    ] as unknown as Parameters<typeof buildNextTaskMap>[0];

    const next = buildNextTaskMap(tasks, overrides);

    expect(next.get(nextTaskKey('regular', SWIFT_RETRIBUTION))).toEqual(['Building Foundations']);
    expect(next.get(nextTaskKey('pve', A_HELPING_HAND))).toEqual(['Building Foundations']);
    // The leak: keying by task id alone let each mode read the other's edge.
    expect(next.get(nextTaskKey('regular', A_HELPING_HAND))).toBeUndefined();
    expect(next.get(nextTaskKey('pve', SWIFT_RETRIBUTION))).toBeUndefined();
  });

  it('falls back to the API requirements when no override applies', () => {
    const tasks = [
      {
        id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        name: 'Unoverridden',
        gameModes: ['regular'],
        taskRequirements: [{ task: { id: 'bbbbbbbbbbbbbbbbbbbbbbbb', name: 'Predecessor' } }],
      },
    ] as unknown as Parameters<typeof buildNextTaskMap>[0];

    const next = buildNextTaskMap(tasks, loadTaskRequirementOverrides('both'));
    expect(next.get(nextTaskKey('regular', 'bbbbbbbbbbbbbbbbbbbbbbbb'))).toEqual(['Unoverridden']);
  });
});
