import { describe, expect, it } from './test-support.js';
import {
  CONDITION_HANDLERS,
  evaluateCondition,
  evaluateContextCondition,
} from '../src/lib/task-unlocks/conditions.js';
import type {
  TaskStatusValue,
  TaskUnlockCondition,
  TaskUnlockState,
  TaskUnlockTiming,
} from '../src/lib/task-unlocks/model.js';

const trader = { id: 'prapor', name: 'Prapor' };
const task = { id: 'debut', name: 'Debut' };

function withTrailingHole<T>(value: T): T[] {
  const sparse = new Array<T>(2);
  sparse[0] = value;
  return sparse;
}

describe('dialogue acknowledgements', () => {
  const dialogue = {
    type: 'dialogue',
    requirementId: 'talk',
    traders: [trader],
  } satisfies TaskUnlockCondition;
  const reason = 'required trader dialogue is acknowledged';
  const missing = { state: 'unknown', reason: 'dialogue flag is not present' };

  it('uses an own flag even when completed IDs disagree or the flag is malformed', () => {
    const check = (talk: unknown, completedConditionIds: string[]) =>
      evaluateCondition(dialogue, { dialogues: { talk: talk as boolean }, completedConditionIds });

    expect(check(true, [])).toEqual({ state: 'met', reason });
    expect(check(false, ['talk'])).toEqual({ state: 'unmet', reason });
    expect(check(1, ['talk'])).toEqual(missing);
  });

  it('uses only complete, dense lists as fallback evidence', () => {
    const check = (completedConditionIds?: string[]) =>
      CONDITION_HANDLERS.dialogue(dialogue, { dialogues: {}, completedConditionIds });

    expect(check(['other', 'talk'])).toEqual({ state: 'met', reason });
    expect(check([])).toEqual({ state: 'unmet', reason });
    expect(check()).toEqual(missing);
    expect(check(['talk', ''])).toEqual(missing);
    expect(check(withTrailingHole('talk'))).toEqual(missing);
  });

  it.each(['__proto__', 'toString'])(
    'distinguishes own and inherited %s flags',
    (requirementId) => {
      const condition = { ...dialogue, requirementId };
      const flags = { [requirementId]: true };
      expect(evaluateCondition(condition, { dialogues: flags })).toEqual({ state: 'met', reason });
      expect(evaluateCondition(condition, { dialogues: Object.create(flags) })).toEqual(missing);
      expect(
        evaluateCondition(condition, { dialogues: {}, completedConditionIds: [requirementId] })
      ).toEqual({ state: 'met', reason });
    }
  );

  it('rejects missing IDs and invalid or sparse trader lists before reading flags', () => {
    for (const override of [
      { requirementId: '' },
      { traders: [] },
      { traders: [trader, { ...trader, name: '' }] },
      { traders: withTrailingHole(trader) },
    ]) {
      expect(
        evaluateCondition({ ...dialogue, ...override }, { dialogues: { talk: true } })
      ).toEqual({ state: 'unknown', reason: 'dialogue requirement definition is invalid' });
    }
  });
});

describe('task status requirements', () => {
  const condition = {
    type: 'taskStatus',
    task,
    statuses: ['Success', 'marked-as_failed'],
  } satisfies TaskUnlockCondition;
  const reason = 'task status is one of: Success, marked-as_failed';

  it('matches any numeric or aliased status and preserves the original labels', () => {
    const check = (debut: TaskStatusValue | TaskStatusValue[]) =>
      evaluateCondition(condition, { taskStatuses: { debut } });
    expect(check(4)).toEqual({ state: 'met', reason });
    expect(check('COMPLETED')).toEqual({ state: 'met', reason });
    expect(check(['started', 'Marked Failed'])).toEqual({ state: 'met', reason });
    expect(check([0, 'accepted'])).toEqual({ state: 'unmet', reason });
  });

  it('reports the first missing requirement or profile value', () => {
    const check = (statuses: string[], state: TaskUnlockState = {}) =>
      CONDITION_HANDLERS.taskStatus({ ...condition, statuses }, state);
    expect(
      evaluateCondition({ ...condition, task: { ...task, id: '' }, statuses: [] }, {})
    ).toEqual({ state: 'unknown', reason: 'task status requirement has an invalid task' });
    expect(check([])).toEqual({
      state: 'unknown',
      reason: 'task status requirement has no supported statuses',
    });
    expect(check(['invalid'])).toEqual({ state: 'unknown', reason: 'task status is not present' });
    expect(check(['invalid'], { taskStatuses: { debut: [] } })).toEqual({
      state: 'unknown',
      reason: 'task status is empty',
    });
  });

  it('rejects a partial match if either side contains a hole or an unsupported status', () => {
    const invalid = { state: 'unknown', reason: 'task status contains an invalid value' };
    for (const statuses of [
      withTrailingHole('complete'),
      ['complete', ''],
      ['complete', 'future'],
    ]) {
      expect(evaluateCondition({ ...condition, statuses }, { taskStatuses: { debut: 4 } })).toEqual(
        invalid
      );
      expect(evaluateCondition(condition, { taskStatuses: { debut: statuses } })).toEqual(invalid);
    }
    expect(evaluateCondition(condition, { taskStatuses: { debut: [4, 99] } })).toEqual(invalid);
  });
});

describe('availability timing', () => {
  const window = { minSeconds: 10, maxSeconds: 20 };
  const elapsed = { state: 'met', reason: 'availability delay has elapsed' };
  const check = (timing: TaskUnlockTiming, nowSeconds?: number, since?: number) =>
    evaluateContextCondition(
      { type: 'availabilityTiming', task, timing },
      {
        nowSeconds,
        taskAvailableSince: since === undefined ? undefined : { debut: since },
      }
    );

  it('keeps the interval from the minimum up to but excluding the maximum unknown', () => {
    const early = { state: 'unmet', reason: 'availability delay is at least 10 seconds' };
    const pending = { state: 'unknown', reason: 'availability delay is between 10 and 20 seconds' };
    expect(check(window, 99, 100)).toEqual(early);
    expect(check(window, 109, 100)).toEqual(early);
    expect(check(window, 110, 100)).toEqual(pending);
    expect(check(window, 119, 100)).toEqual(pending);
    expect(check(window, 120, 100)).toEqual(elapsed);
  });

  it('defaults the minimum to zero and the maximum to the minimum', () => {
    expect(check({}, 0, 0)).toEqual(elapsed);
    expect(check({ minSeconds: 10 }, 10, 0)).toEqual(elapsed);
    expect(check({ maxSeconds: 10 }, 0, 0)).toEqual({
      state: 'unknown',
      reason: 'availability delay is between 0 and 10 seconds',
    });
  });

  it('checks both clocks before the definition and rejects overflow separately', () => {
    const missing = { state: 'unknown', reason: 'availability timing state is not present' };
    for (const value of [undefined, NaN, Infinity, -Infinity]) {
      expect(check(window, value, 0)).toEqual(missing);
      expect(check(window, 0, value)).toEqual(missing);
    }
    expect(check({ minSeconds: -1 })).toEqual(missing);
    expect(check(window, Number.MAX_VALUE, -Number.MAX_VALUE)).toEqual({
      state: 'unknown',
      reason: 'availability timing state is invalid',
    });
  });

  it('rejects negative, non-finite and inverted bounds', () => {
    for (const timing of [
      { minSeconds: -1 },
      { maxSeconds: -1 },
      { minSeconds: NaN },
      { maxSeconds: Infinity },
      { minSeconds: 2, maxSeconds: 1 },
    ]) {
      expect(check(timing, 10, 0)).toEqual({
        state: 'unknown',
        reason: 'availability timing definition is invalid',
      });
    }
  });
});

describe('account access and story progress', () => {
  it('keeps Lightkeeper and map access independent of trader unlocks', () => {
    const state = { lightkeeperUnlocked: true, mapAccess: { lighthouse: false } };
    const map = { id: 'lighthouse', name: 'Lighthouse' };
    expect(evaluateContextCondition({ type: 'lightkeeperAccess' }, state)).toEqual({
      state: 'met',
      reason: 'Lightkeeper access is unlocked',
    });
    expect(evaluateContextCondition({ type: 'mapAccess', map }, state)).toEqual({
      state: 'unmet',
      reason: 'task map is accessible',
    });
  });

  it('requires an explicit boolean for the task giver', () => {
    const check = (state: TaskUnlockState) =>
      evaluateContextCondition({ type: 'traderUnlocked', trader }, state);
    const reason = 'task-giver trader is unlocked';
    const missing = { state: 'unknown', reason: 'trader unlock state is not present or invalid' };
    expect(check({ traderUnlocked: { prapor: true } })).toEqual({ state: 'met', reason });
    expect(check({ traderUnlocked: { prapor: false } })).toEqual({ state: 'unmet', reason });
    expect(check({})).toEqual(missing);
    expect(check({ traderUnlocked: { prapor: 'yes' as unknown as boolean } })).toEqual(missing);
  });

  const storyChapter = { id: 'chapter', name: 'Chapter' };
  it('distinguishes absent chapter progress from an explicit false', () => {
    const condition = { type: 'storyChapterProgress', storyChapter } satisfies TaskUnlockCondition;
    const reason = 'story chapter has reached the unlock point';
    expect(evaluateCondition(condition, {})).toEqual({
      state: 'unknown',
      reason: 'story chapter progress is not present or invalid',
    });
    expect(evaluateCondition(condition, { storyChapters: { chapter: false } })).toEqual({
      state: 'unmet',
      reason,
    });
    expect(evaluateCondition(condition, { storyChapters: { chapter: true } })).toEqual({
      state: 'met',
      reason,
    });
  });

  it('requires own completion flags at both levels of the objective map', () => {
    const condition = {
      type: 'storyObjective',
      storyChapter,
      requirementId: 'find',
      objective: { id: 'key', name: 'Find the key' },
    } satisfies TaskUnlockCondition;
    const check = (storyObjectives: TaskUnlockState['storyObjectives']) =>
      CONDITION_HANDLERS.storyObjective(condition, { storyObjectives });
    const missing = {
      state: 'unknown',
      reason: 'story objective completion is not present or invalid',
    };
    const chapter = { key: true };
    expect(check({ chapter })).toEqual({
      state: 'met',
      reason: 'story objective completed: Find the key',
    });
    expect(check({ chapter: { key: false } })).toEqual({
      state: 'unmet',
      reason: 'requires story objective: Find the key',
    });
    expect(check(Object.create({ chapter }))).toEqual(missing);
    expect(check({ chapter: Object.create(chapter) })).toEqual(missing);
    expect(check({ chapter: {} })).toEqual(missing);
  });
});

describe('static condition handlers', () => {
  it('reads separate player level, trader level and reputation values', () => {
    const state = {
      playerLevel: 10,
      traderLevels: { prapor: 2 },
      traderReputation: { prapor: 0.3 },
    };
    const gate = { trader, requirementId: 'gate', value: 2, compareMethod: '>=' } as const;
    expect(
      evaluateCondition({ type: 'playerLevel', compareMethod: '>=', value: 10 }, state)
    ).toEqual({
      state: 'met',
      reason: 'player level >= 10',
    });
    expect(evaluateCondition({ type: 'traderLevel', ...gate }, state)).toEqual({
      state: 'met',
      reason: 'trader level >= 2',
    });
    expect(evaluateCondition({ type: 'traderReputation', ...gate }, state)).toEqual({
      state: 'unmet',
      reason: 'trader reputation >= 2',
    });
  });

  it('requires the prestige definition to agree with its threshold', () => {
    const condition = {
      type: 'prestigeLevel',
      prestige: { name: 'Second', prestigeLevel: 2 },
      compareMethod: '>=',
      value: 2,
    } satisfies TaskUnlockCondition;
    const state = { prestigeLevel: 2 };
    expect(evaluateCondition(condition, state)).toEqual({
      state: 'met',
      reason: 'prestige level >= 2',
    });
    expect(evaluateCondition({ ...condition, value: 1 }, state)).toEqual({
      state: 'unknown',
      reason: 'prestige requirement is malformed',
    });
    expect(evaluateCondition(condition, {})).toEqual({
      state: 'unknown',
      reason: 'prestige level is not present',
    });
  });

  it('compares finite global values by variable ID, independently of the requirement ID', () => {
    const condition = {
      type: 'globalVariable',
      requirementId: 'gate',
      variableId: 'count',
      compareMethod: '>',
      value: 3,
    } satisfies TaskUnlockCondition;
    const check = (count: number) =>
      evaluateCondition(condition, { globalVariables: { gate: 10, count } });
    expect(check(3)).toEqual({ state: 'unmet', reason: 'global variable count > 3' });
    expect(check(4)).toEqual({ state: 'met', reason: 'global variable count > 3' });
    expect(check(NaN)).toEqual({
      state: 'unknown',
      reason: 'global variable count is not present',
    });
    expect(evaluateCondition({ ...condition, variableId: '' }, {})).toEqual({
      state: 'unknown',
      reason: 'global variable requirement definition is invalid',
    });
  });

  it('compares factions case-insensitively and rejects blanks', () => {
    const condition = { type: 'faction', faction: 'BEAR' } satisfies TaskUnlockCondition;
    const check = (faction: string) => evaluateCondition(condition, { faction });
    expect(check('BeAr')).toEqual({ state: 'met', reason: 'faction is BEAR' });
    expect(check('USEC')).toEqual({ state: 'unmet', reason: 'faction is BEAR' });
    expect(check('')).toEqual({ state: 'unknown', reason: 'faction is not present or invalid' });
  });

  it('preserves the original unsupported requirement type', () => {
    expect(
      evaluateCondition({ type: 'unknown', requirementId: 'gate', requirementType: 'future' }, {})
    ).toEqual({ state: 'unknown', reason: 'unsupported requirement type: future' });
  });
});
