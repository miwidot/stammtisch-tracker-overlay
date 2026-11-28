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
const sharedAdditions = loadJson5File<Record<string, TaskAddition>>(
  join(srcDir, 'additions', 'tasksAdd.json5')
);
const pveAdditions = loadJson5File<Record<string, TaskAddition>>(
  join(srcDir, 'additions', 'modes', 'pve', 'tasksAdd.json5')
);
const additions = { ...sharedAdditions, ...pveAdditions };

function unlockStatus(id: string, taskStatuses: Record<string, number>, nowSeconds = 105) {
  const entry = additions[id];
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
  it('publishes Scope and Ease in every mode and keeps the other follow-ups in PvE', () => {
    type Scope = { tasksAdd?: Record<string, unknown> };
    type Built = Scope & { modes: Record<string, Scope> };

    for (const file of ['overlay.json', 'overlay-neutral.json']) {
      const built = loadJsonFile<Built>(join(distDir, file));
      for (const id of [scope, ease, jaeger, lightkeeper]) {
        const isShared = id === scope || id === ease;
        expect(built.tasksAdd?.[id] !== undefined).toBe(isShared);
        expect(built.modes.pve?.tasksAdd?.[id] !== undefined).toBe(!isShared);
        expect(built.modes.regular?.tasksAdd?.[id]).toBeUndefined();
        expect(built.modes['pvp-season']?.tasksAdd?.[id]).toBeUndefined();
      }
    }
  });

  it('unlocks Scope, then the Peacekeeper and Jaeger jobs on completion', () => {
    for (const [id, predecessor] of [
      [scope, familiarFace],
      [ease, scope],
      [jaeger, scope],
    ] as const) {
      expect(unlockStatus(id, { [predecessor]: 2 })).toBe('blocked');
      expect(unlockStatus(id, { [predecessor]: 4 })).toBe('available');
    }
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
      expect(additions[failed]?.failConditions).toMatchObject([
        { type: 'taskStatus', task: { id: completed }, status: ['complete'] },
      ]);
    }
  });
});
