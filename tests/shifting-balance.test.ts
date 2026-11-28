import { join } from 'node:path';
import {
  deriveTaskUnlockDefinition,
  evaluateTaskUnlock,
  getProjectPaths,
  loadJson5File,
  loadJsonFile,
  type TaskAddition,
  type TaskData,
} from '../src/lib/index.js';
import { describe, expect, it } from './test-support.js';

const familiarFace = '6a763df2161e4b45b1015663';
const scope = '6a763f35ce9a947b4d0918b6';
const ease = '6a764462e432ba0a190a7fe9';
const jaeger = '6a76466e752258ce02073d07';
const lightkeeper = '6a885ad91006f9d30a0ed61b';

const { srcDir, distDir } = getProjectPaths();
const pveAdditions = loadJson5File<Record<string, TaskAddition>>(
  join(srcDir, 'additions', 'modes', 'pve', 'tasksAdd.json5')
);

function unlockStatus(id: string, taskStatuses: Record<string, number>, nowSeconds = 105) {
  const entry = pveAdditions[id];
  if (!entry?.trader.id || !entry.map) throw new Error(`Incomplete task fixture: ${id}`);
  const task: TaskData = {
    id: entry.id,
    name: entry.name,
    trader: { id: entry.trader.id, name: entry.trader.name },
    map: entry.map,
    taskRequirements: entry.taskRequirements,
    availableDelaySecondsMin: entry.availableDelaySecondsMin,
    availableDelaySecondsMax: entry.availableDelaySecondsMax,
  };
  return evaluateTaskUnlock(task, deriveTaskUnlockDefinition(task), {
    taskStatuses,
    traderUnlocked: { [entry.trader.id]: true },
    mapAccess: { [entry.map.id]: true },
    taskAvailableSince: { [id]: 100 },
    nowSeconds,
  }).status;
}

describe('Shifting Balance additions', () => {
  it('leaves upstream quests out of additions and keeps the remaining follow-ups in PvE', () => {
    type Scope = { tasksAdd?: Record<string, unknown> };
    type Built = Scope & { modes: Record<string, Scope>; tasks: Record<string, unknown> };

    for (const file of ['overlay.json', 'overlay-neutral.json']) {
      const built = loadJsonFile<Built>(join(distDir, file));
      for (const id of [familiarFace, scope, ease, jaeger, lightkeeper]) {
        expect(built.tasksAdd?.[id]).toBeUndefined();
        expect(built.modes.pve?.tasksAdd?.[id] !== undefined).toBe(
          id === jaeger || id === lightkeeper
        );
        expect(built.modes.regular?.tasksAdd?.[id]).toBeUndefined();
        expect(built.modes['pvp-season']?.tasksAdd?.[id]).toBeUndefined();
      }
      expect(built.tasks[familiarFace]).toEqual({
        objectives: { '6a763e19bd8de85aeadb9ae9': { exitStatus: ['Survived', 'Runner'] } },
      });
    }
  });

  it('unlocks the PvE Jaeger job when Scope the Clearing is complete', () => {
    expect(unlockStatus(jaeger, { [scope]: 2 })).toBe('blocked');
    expect(unlockStatus(jaeger, { [scope]: 4 })).toBe('available');
  });

  it('unlocks Lightkeeper after Jaeger is active and preserves both completion failures', () => {
    expect(unlockStatus(lightkeeper, { [scope]: 4, [jaeger]: 1 })).toBe('blocked');
    expect(unlockStatus(lightkeeper, { [jaeger]: 2 }, 105)).toBe('available');
    expect(unlockStatus(lightkeeper, { [jaeger]: 2 }, 104)).not.toBe('available');
    expect(unlockStatus(lightkeeper, { [jaeger]: 4 })).toBe('blocked');

    for (const [failed, completed] of [
      [jaeger, lightkeeper],
      [lightkeeper, jaeger],
    ] as const) {
      expect(pveAdditions[failed]?.failConditions).toMatchObject([
        { type: 'taskStatus', task: { id: completed }, status: ['complete'] },
      ]);
    }
  });
});
