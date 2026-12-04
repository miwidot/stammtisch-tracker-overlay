import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from './test-support.js';
import { initializeValidators, validateFile } from '../scripts/validate.js';
import { assertTaskIdAliases } from '../src/lib/task-id-aliases.js';
import { getProjectPaths, loadJson5File, loadJsonFile } from '../src/lib/file-loader.js';
import { selectTaskAdditions } from '../src/lib/tarkov-api-shared.cjs';
import { SUPPORTED_GAME_MODES, type TaskAddition, type TaskIdAliases } from '../src/lib/types.js';

const fixture = () =>
  loadJsonFile<TaskIdAliases>(join(import.meta.dirname, 'fixtures/task-id-aliases.json'));
const validators = initializeValidators();
const validate = (data: unknown) => {
  const dir = mkdtempSync(join(tmpdir(), 'task-alias-test-'));
  try {
    const file = join(dir, 'aliases.json5');
    writeFileSync(file, JSON.stringify(data));
    return validateFile(file, 'additions/taskIdAliases.json5', validators);
  } finally {
    rmSync(dir, { recursive: true });
  }
};

describe('task identity contract', () => {
  it('accepts the two verified tasks without assuming PvE identity', () => {
    const aliases = fixture();
    expect(validate(aliases).valid).toBe(true);
    expect(aliases.modes.pve).toEqual({ tasks: {}, objectives: {} });
    expect(Object.keys(aliases.modes['pvp-season'].tasks)).toHaveLength(2);
  });

  it('publishes Honest Review identities and all saved objective keys in their verified modes', () => {
    const { srcDir } = getProjectPaths();
    const additionsDir = join(srcDir, 'additions');
    const shared = loadJson5File<Record<string, TaskAddition>>(
      join(additionsDir, 'tasksAdd.json5')
    );
    const aliases = loadJson5File<TaskIdAliases>(join(additionsDir, 'taskIdAliases.json5'));
    const verified = fixture().modes.regular;
    const legacyId = 'placeholder_honest_review';
    const canonicalId = verified.tasks[legacyId]!;
    const legacyBtr = 'placeholder_i_m_something_of_a_btr_myself';
    const legacyFare = 'placeholder_pay_the_fare';
    const canonicalBtr = '6a76457a80a94c0cbf0b07ae';
    const canonicalFare = '6a8b8266f47489e5720a63b7';
    const btrObjective = '6a76457a80a94c0cbf0b07b4';
    const fareObjectives = [
      '6a8b85fd472a1ffa20ebc8ad',
      '6a8b86196df2936915f4992e',
      '6a8b86294804952e81f08998',
      '6a8b8645c56d6577d750b694',
      '6a8b868a95645f8bdf3cb6dc',
      '6a8b86a07a27f565f8332f4d',
    ];

    for (const mode of SUPPORTED_GAME_MODES) {
      const modeFile = join(additionsDir, 'modes', mode, 'tasksAdd.json5');
      const modeAdditions = existsSync(modeFile)
        ? loadJson5File<Record<string, TaskAddition>>(modeFile)
        : undefined;
      const tasks = selectTaskAdditions(shared, modeAdditions);
      const isPve = mode === 'pve';
      const ledger = aliases.modes[mode];
      expect(ledger.tasks[legacyId]).toBe(canonicalId);
      expect(tasks.has(legacyId)).toBe(false);
      expect(
        Object.fromEntries(
          Object.entries(ledger.objectives).filter(([, alias]) => alias.taskId === canonicalId)
        )
      ).toEqual(verified.objectives);
      expect(
        tasks
          .get(canonicalId)
          ?.objectives?.map((objective) => objective.id)
          .sort()
      ).toEqual(
        Object.values(verified.objectives)
          .map(({ id }) => id)
          .sort()
      );

      const followUpId = isPve ? canonicalBtr : legacyBtr;
      expect(tasks.get(followUpId)?.taskRequirements).toEqual([
        { task: { id: canonicalId, name: 'Honest Review' }, status: ['complete'] },
      ]);
      expect(ledger.tasks[legacyBtr]).toBe(isPve ? canonicalBtr : undefined);
      expect(ledger.tasks[legacyFare]).toBe(isPve ? canonicalFare : undefined);
      expect(tasks.has(legacyBtr)).toBe(!isPve);
      expect(tasks.has(legacyFare)).toBe(!isPve);
      expect(tasks.has(canonicalBtr)).toBe(isPve);
      expect(tasks.has(canonicalFare)).toBe(isPve);

      if (isPve) {
        expect(tasks.get(canonicalBtr)?.objectives?.map(({ id }) => id)).toEqual([btrObjective]);
        expect(ledger.objectives[legacyBtr + '_obj01']).toEqual({
          id: btrObjective,
          taskId: canonicalBtr,
        });
        expect(ledger.objectives[legacyBtr + '_obj02']).toBeUndefined();
        expect(tasks.get(canonicalFare)?.objectives?.map(({ id }) => id)).toEqual(fareObjectives);
        for (const [index, id] of fareObjectives.entries()) {
          expect(ledger.objectives[legacyFare + '_obj0' + (index + 1)]).toEqual({
            id,
            taskId: canonicalFare,
          });
        }
      }
    }
  });

  it.each([null, {}, { schemaVersion: 2, modes: {} }])(
    'rejects malformed envelopes: %j',
    (value) => {
      expect(validate(value).valid).toBe(false);
    }
  );

  it('rejects unknown modes and real IDs as alias sources', () => {
    const aliases = fixture();
    Object.assign(aliases.modes, { other: aliases.modes.regular });
    expect(validate(aliases).valid).toBe(false);
    const valid = fixture();
    valid.modes.regular.tasks['6a764077161e4b45b101566e'] = '6a764077161e4b45b101566e';
    expect(validate(valid).valid).toBe(false);
  });

  it('rejects ambiguous task targets in validation and build guards', () => {
    const aliases = fixture();
    aliases.modes.regular.tasks.placeholder_other = '6a764077161e4b45b101566e';
    expect(validate(aliases).valid).toBe(false);
    expect(() => assertTaskIdAliases(aliases)).toThrow('Duplicate task');
  });

  it('rejects objective collisions and incorrect parent tasks', () => {
    const aliases = fixture();
    const objectives = aliases.modes.regular.objectives;
    objectives.placeholder_honest_review_obj02 = { ...objectives.placeholder_honest_review_obj01 };
    expect(validate(aliases).valid).toBe(false);
    const wrongParent = fixture();
    wrongParent.modes.regular.objectives.placeholder_honest_review_obj01.taskId =
      '6a4f528221e50974ab006f6f';
    expect(validate(wrongParent).valid).toBe(false);
    expect(() => assertTaskIdAliases(wrongParent)).toThrow('parent task');
  });
});
