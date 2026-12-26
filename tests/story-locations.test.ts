import { mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import https from 'node:https';
import { auditStoryLocations } from '../scripts/eft-story-locations.js';
import { CHAPTER_QUEST_ID } from '../scripts/lib/story-objectives.js';
import { describe, it, expect } from './test-support.js';
import {
  collectPoints,
  digest,
  fixedSpawns,
  locationKey,
  mapBounds,
  markerData,
  pickupId,
  readLocations,
} from '../scripts/lib/story-locations.js';
import { readFileSync } from 'node:fs';
import JSON5 from 'json5';
import type { StoryChapter } from '../src/lib/types/story.js';

const item = '68e638cf85c63c556c0272db';
const map = { id: '5714dc692459777137212e12', name: 'Streets of Tarkov' };
const point = { x: 10, y: 2, z: 30 };
const other = { ...point, x: 12 };
const inside = mapBounds({ spawns: [{ position: point }], lootLoose: [] });
const template = { Root: 'root', Items: [{ _id: 'root', _tpl: item }], Position: point };
const spawn = { template, probability: 1 };
const locations = [{ map, positions: [point, other] }];
const find = {
  id: 'one',
  conditionType: 'FindItem',
  value: 1,
  target: ['[' + item + '] Fragment'],
};
describe('story location evidence', () => {
  it('joins only a single pickup or positive readable target to its source quest', () => {
    expect(locationKey('quest', find)).toBe('quest/one/FindItem/' + item);
    expect(pickupId({ conditionType: 'CompletableItem', isCompleted: true, target: item })).toBe(
      item
    );
    for (const c of [
      { ...find, value: 2 },
      { ...find, target: [item, item] },
      { ...find, conditionType: 'HandoverItem' },
      { conditionType: 'CompletableItem', isCompleted: false, target: item },
    ])
      expect(pickupId(c)).toBeNull();
  });
  it('omits random pools, contained items and disabled spawns', () => {
    const spawns = fixedSpawns({
      spawnpointsForced: [{ ...spawn, probability: 0 }],
      spawnpoints: [spawn, { template: { ...template, IsAlwaysSpawn: true }, probability: 1 }],
    });
    expect(spawns).toHaveLength(2);
    expect(
      collectPoints(
        map,
        [spawns[0], { ...spawn, template: { ...template, Root: 'different' } }],
        new Set([item]),
        inside
      )
    ).toEqual([]);
  });
  it('uses weighted group positions once without adding the group origin', () => {
    const group = {
      ...spawn,
      template: {
        ...template,
        Position: { ...point, x: 999 },
        IsGroupPosition: true,
        GroupPositions: [
          { Weight: 1, Position: other },
          { Weight: 0, Position: { ...point, x: 14 } },
          { Weight: 2, Position: point },
        ],
      },
    };
    expect(collectPoints(map, [group, spawn], new Set([item]), inside)).toEqual([
      { item, location: locations[0] },
    ]);
  });
  it('rejects outliers, invalid heights and placeholder origins', () => {
    for (const Position of [
      { ...point, z: 999 },
      { ...point, y: NaN },
      { x: 0, y: 0, z: 0 },
    ])
      expect(() =>
        collectPoints(
          map,
          [{ ...spawn, template: { ...template, Position } }],
          new Set([item]),
          inside
        )
      ).toThrow(/invalid spawn/);
  });
  it('preserves explicit visibility without assuming a layout parent is a gate', () => {
    const known = new Set(['one', 'two']);
    const gate = { conditionType: 'CompleteCondition', target: 'two' };
    expect(
      markerData({ ...find, parentId: 'two', visibilityConditions: [] }, locations, known)
    ).toEqual({ possibleLocations: locations });
    expect(
      markerData({ ...find, visibilityConditions: [gate] }, locations, known)
        ?.visibilityConditionIds
    ).toEqual(['two']);
    for (const g of [
      { ...gate, target: 'one' },
      { ...gate, target: 'missing' },
      { ...gate, conditionType: 'unknown' },
    ])
      expect(markerData({ ...find, visibilityConditions: [g] }, locations, known)).toBeNull();
  });
  it('refuses changed coordinates under the same pin', () => {
    const payload = JSON.stringify({ one: locations });
    expect(() => readLocations(payload, { sha256: digest('{}') })).toThrow(/index changed/);
  });
  it('audits public modes without promoting seasonal-only or ordinary loot', async () => {
    const quest = '67b892b4884d39aaea04ef26';
    const seasonal = '68dbc04cd700686fbf0d77bd';
    const conditions = [
      { ...find, id: 'first', visibilityConditions: [] },
      { ...find, id: 'second', target: [seasonal], visibilityConditions: [] },
      { id: 'third', conditionType: 'VisitPlace', target: 'unmapped' },
    ];
    const reference = [
      {
        _id: CHAPTER_QUEST_ID.tour,
        conditions: { AvailableForFinish: [{ conditionType: 'Quest', target: quest }] },
      },
      {
        _id: quest,
        conditions: { AvailableForFinish: conditions },
        localization: { en: { first: 'Read note', second: 'Get supplies', third: 'Visit tower' } },
      },
    ];
    const get = mock.method(https, 'get', (origin: string, options: { path: string }) => {
      expect(origin).toBe('https://raw.githubusercontent.com');
      const payload = options.path.endsWith('/templates/quests.json')
        ? { [quest]: reference[1] }
        : {
            spawnpoints: [],
            spawnpointsForced: [
              spawn,
              { ...spawn, template: { ...template, Items: [{ _id: 'root', _tpl: seasonal }] } },
            ],
          };
      const request = new EventEmitter();
      const response = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
        statusCode: 200,
      });
      queueMicrotask(() => request.emit('response', response));
      return request;
    });
    const original = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/maps_en')) return Response.json({ data: { name: map.name } });
      if (url.endsWith('/maps'))
        return Response.json({
          data: {
            maps: {
              [map.id]: {
                ...map,
                name: 'name',
                nameId: 'streets',
                spawns: [{ position: point }],
                lootLoose: [],
              },
            },
          },
        });
      const questItems = url.includes('pvp-season') ? { [seasonal]: {} } : { [item]: {} };
      return Response.json({ data: { tasks: {}, questItems } });
    };
    try {
      const { rows, summary } = await auditStoryLocations(reference);
      expect(rows.map((row) => row.reason)).toEqual([
        'mapped',
        'non-quest-item',
        'unresolved-trigger',
      ]);
      expect(summary.distinctPositions).toBe(1);
      expect(summary.corroboratedPickups).toBe(1);
      expect(rows[0].locations).toEqual([{ map, positions: [point] }]);
      const changed = structuredClone(reference);
      Object.assign(changed[1].conditions.AvailableForFinish[0], {
        visibilityConditions: [{ conditionType: 'CompleteCondition', target: 'second' }],
      });
      await expect(auditStoryLocations(changed)).rejects.toThrow(/No story locations/);
    } finally {
      get.mock.restore();
      globalThis.fetch = original;
    }
  });
  it('keeps the patch, fragment and note as single objectives with alternatives', () => {
    const chapters = JSON5.parse(
      readFileSync('src/additions/storyChapters.json5', 'utf8')
    ) as Record<string, StoryChapter>;
    const all = Object.values(chapters).flatMap((c) => Object.values(c.objectives ?? {}));
    const places = (id: string) => all.find((o) => o.id === id)?.possibleLocations;
    expect(places('68cad2c2abcd16d97906a2d2')?.map((l) => l.map.name)).toEqual([
      'Customs',
      'Woods',
      'Lighthouse',
      'Reserve',
    ]);
    expect(places('67dbffc1b68b82b75762d7f9')?.[0].positions).toHaveLength(2);
    expect(places('68e8d7b563fa6ade0f6327e5')?.map((l) => l.map.name)).toContain('Ground Zero 21+');
    expect(places('67dbffd3805e26244091af8e')).toBeUndefined();
  });
});
