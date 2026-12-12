import { describe, expect, it } from './test-support.js';
import { fileURLToPath } from 'node:url';
import {
  counterGroups,
  loadJson5File,
  SUPPORTED_GAME_MODES,
  type ProgressionCounterRegistry,
  type TraderTaskGroupRegistry,
} from '../src/lib/index.js';

const load = <T>(file: string): T =>
  loadJson5File<T>(fileURLToPath(new URL(`../src/additions/${file}`, import.meta.url)));
const groups = load<TraderTaskGroupRegistry>('traderTaskGroups.json5');
const counters = load<ProgressionCounterRegistry>('progressionCounters.json5');

const WET_JOB_1 = '5a27bb8386f7741c770d2d0a';
// Peacekeeper "Loyalty Level 1" in a 1.2.5 PvP Seasonal client.
const PEACEKEEPER_LL1 = [
  '66aa58245ab22944110db6e9', // New Paths
  '675c1d6d59b0575973008fc7', // Seizing the Initiative
  '5a27bafb86f7741c73584017', // Chemical Experiments
  '5b4794cb86f774598100d5d4', // Metal Birds
];

describe('traderTaskGroups', () => {
  it.each(SUPPORTED_GAME_MODES)('publishes a block for %s', (mode) => {
    expect(Object.keys(groups[mode] ?? {}).length).toBeGreaterThan(0);
  });

  it.each(SUPPORTED_GAME_MODES)('matches the in-game Peacekeeper task list in %s', (mode) => {
    expect(groups[mode]?.[WET_JOB_1]).toBe(0);
    for (const id of PEACEKEEPER_LL1) expect(groups[mode]?.[id]).toBe(1);
  });

  it.each(SUPPORTED_GAME_MODES)('preserves the 1.3.5 trader sections in %s', (mode) => {
    expect(groups[mode]).toMatchObject({
      '6a7ae35b2dbf91eb050af95a': 3, // Invasive Therapy
      '6a7aef2360157cb5e3029a5f': 3, // Stimulating Demand
      '6a7b0df31ea00c9a980e2742': 3, // Sisyphus
      '6a7af2e48fddc3979d0510b8': 3, // Akimbo
      '6391372c8ba6894d155e77d7': 0, // Broadcast - Part 4
      '64ee99639878a0569d6ec8c9': 0, // Broadcast - Part 5
      '6a763df2161e4b45b1015663': 0, // A Familiar Face...
      '6a763f35ce9a947b4d0918b6': 0, // Scope the Clearing
      '6a764077161e4b45b101566e': 0, // Honest Review
      '6a764462e432ba0a190a7fe9': 0, // Ease the Move
    });
    // Only PvE currently publishes these tasks under their game IDs.
    for (const id of [
      '6a76457a80a94c0cbf0b07ae', // I'm Something of a BTR Myself
      '6a76466e752258ce02073d07', // Cut Down to the Root
      '6a885ad91006f9d30a0ed61b', // Preserve a Valuable Piece
    ]) {
      expect(groups[mode]?.[id], id).toBe(mode === 'pve' ? 0 : undefined);
    }
  });

  it.each(SUPPORTED_GAME_MODES)(
    'places every grouped pool task in its pool loyalty level in %s',
    (mode) => {
      const mismatches: string[] = [];
      let compared = 0;
      for (const [variableId, entry] of Object.entries(counters[mode] ?? {})) {
        expect(entry.pool, variableId).toBeDefined();
        const derived = counterGroups(entry.derivation);
        expect(derived, variableId).toBeDefined();
        for (const id of derived!.flatMap((group) => group.ids)) {
          const group = groups[mode]?.[id];
          if (group === undefined) continue;
          compared += 1;
          if (group !== entry.pool!.loyaltyLevel) mismatches.push(`${variableId}:${id}=${group}`);
        }
      }
      expect(mismatches).toEqual([]);
      // 27 pools hold ~270 tasks; most must be grouped or the files have drifted apart.
      expect(compared).toBeGreaterThan(200);
    }
  );
});
