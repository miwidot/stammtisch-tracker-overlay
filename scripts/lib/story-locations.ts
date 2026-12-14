import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { StoryObjectiveLocation, StoryObjectiveMapRef } from '../../src/lib/types/story.js';
import { bareId, type JsonRecord } from './story-objectives.js';

export type LocationIndex = Record<string, StoryObjectiveLocation[]>;
export const indexPath = 'data/eft/story-locations.json';
export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

export function readLocations(
  file = readFileSync(indexPath, 'utf8'),
  pin: { sha256: string } = JSON.parse(readFileSync('scripts/story-locations.lock.json', 'utf8'))
): LocationIndex {
  if (digest(file) !== pin.sha256)
    throw new Error(
      'Story location index changed. Review the audit before updating the location pin.'
    );
  return JSON.parse(file);
}

export function pickupId(condition: JsonRecord): string | null {
  const { conditionType, target, value, isCompleted } = condition;
  if (conditionType === 'CompletableItem' && isCompleted === true) return bareId(target);
  if (
    conditionType === 'FindItem' &&
    Array.isArray(target) &&
    target.length === 1 &&
    (value === 1 || value === '1')
  )
    return bareId(target[0]);
  return null;
}

export function locationKey(questId: string, condition: JsonRecord) {
  const target = pickupId(condition);
  return target ? [questId, condition.id, condition.conditionType, target].join('/') : null;
}

// Visibility is only one gate. A client must also establish quest and route availability.
export function markerData(
  condition: JsonRecord,
  possibleLocations: StoryObjectiveLocation[],
  known: Set<string>
) {
  const gates = condition.visibilityConditions;
  if (
    !Array.isArray(gates) ||
    gates.some(
      (g) =>
        g?.conditionType !== 'CompleteCondition' ||
        !known.has(g.target) ||
        g.target === condition.id
    )
  )
    return null;
  const visibilityConditionIds = [...new Set<string>(gates.map((g) => g.target))];
  return {
    possibleLocations,
    ...(visibilityConditionIds.length ? { visibilityConditionIds } : {}),
  };
}

type Point = { x: number; y: number; z: number };
function validPoint(p: Point) {
  return p && [p.x, p.y, p.z].every(Number.isFinite);
}

// The public feed clusters loot points. Use its extent to catch axis/map mistakes,
// never snap a pickup to a cluster center.
export function mapBounds(map: JsonRecord) {
  const points: Point[] = [...map.spawns, ...map.lootLoose]
    .map((p) => p.position)
    .filter(validPoint);
  if (!points.length) throw new Error('No coordinate reference for ' + map.nameId);
  const axes = ['x', 'y', 'z'] as const;
  const ranges = axes.map((axis) => {
    const values = points.map((p) => p[axis]);
    return { axis, min: Math.min(...values) - 25, max: Math.max(...values) + 25 };
  });
  return (p: Point) =>
    validPoint(p) &&
    (p.x !== 0 || p.y !== 0 || p.z !== 0) &&
    ranges.every(({ axis, min, max }) => p[axis] >= min && p[axis] <= max);
}

export function fixedSpawns(data: JsonRecord) {
  return [
    ...data.spawnpointsForced,
    ...data.spawnpoints.filter(
      (p: JsonRecord) => p.template.IsAlwaysSpawn === true && p.template.Items.length === 1
    ),
  ];
}

export function collectPoints(
  map: StoryObjectiveMapRef,
  spawns: JsonRecord[],
  targets: Set<string>,
  inside: (p: Point) => boolean
) {
  const hits = new Map<string, Map<string, Point>>();
  for (const { template, probability } of spawns) {
    const root = template.Items.find((i: JsonRecord) => i._id === template.Root);
    if (
      !root ||
      !targets.has(root._tpl) ||
      template.IsContainer ||
      !Number.isFinite(probability) ||
      probability <= 0
    )
      continue;
    const candidates: Point[] = template.IsGroupPosition
      ? template.GroupPositions.filter((g: JsonRecord) => g.Weight > 0).map(
          (g: JsonRecord) => g.Position
        )
      : [template.Position];
    if (!candidates.length || !candidates.every(inside))
      throw new Error('Review invalid spawn ' + map.name + ' ' + root._tpl);
    for (const { x, y, z } of candidates) {
      const positions = hits.get(root._tpl) ?? new Map<string, Point>();
      positions.set([x, y, z].join(','), { x, y, z });
      hits.set(root._tpl, positions);
    }
  }
  return Array.from(hits, ([item, points]) => ({
    item,
    location: {
      map,
      positions: [...points.values()].sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z),
    },
  }));
}
