import { isDirectExecution } from '../src/lib/index.js';
import { mkdirSync } from 'node:fs';
import { fetchTarkovEnvelope } from '../src/lib/tarkov-api.js';
import { writeFileAtomicSync } from './lib/atomic-write.js';
import { loot, sptQuests, sptRevision } from './lib/story-loot.js';
import {
  collectPoints,
  digest,
  fixedSpawns,
  indexPath,
  locationKey,
  mapBounds,
  markerData,
  pickupId,
  type LocationIndex,
} from './lib/story-locations.js';
import {
  CHAPTER_QUEST_ID,
  expandChapterObjectives,
  indexQuests,
  type JsonRecord,
} from './lib/story-objectives.js';
import { loadReference } from './lib/story-reference.js';

async function feed(path: string): Promise<JsonRecord> {
  return (await fetchTarkovEnvelope(path)).data as JsonRecord;
}

async function sources(mode: string) {
  const [maps, tasks] = await Promise.all([feed(mode + '/maps'), feed(mode + '/tasks')]);
  if (!Object.keys(maps.maps).length || !Object.keys(tasks.questItems).length)
    throw new Error('Empty map or quest item feed: ' + mode);
  return { mode, maps: maps.maps, items: tasks.questItems, tasks: tasks.tasks };
}

function candidates(reference: JsonRecord[]) {
  const quests = indexQuests(reference);
  return Object.entries(CHAPTER_QUEST_ID).flatMap(([chapter, id]) =>
    expandChapterObjectives(id, quests).objectives.map(({ sourceQuestId, id, text }) => {
      const quest = quests.get(sourceQuestId)!;
      const condition: JsonRecord = quest.conditions.AvailableForFinish.find(
        (c: JsonRecord) => c.id === id
      );
      const triggers = [condition, ...(condition.counter?.conditions ?? [])].flatMap((c) =>
        ['LocationTrigger', 'VisitPlace'].includes(c.conditionType)
          ? [c.target]
          : (c.zoneIds ?? (c.zoneId ? [c.zoneId] : []))
      );
      return {
        chapter,
        sourceQuestId,
        id,
        text,
        condition,
        triggers,
        item: pickupId(condition),
        key: locationKey(sourceQuestId, condition),
      };
    })
  );
}

type Feed = Awaited<ReturnType<typeof sources>>;
type Objective = ReturnType<typeof candidates>[number];

function pickupTargets(objectives: Objective[], regular: Feed, pve: Feed) {
  // Some documents have a FindItem and a separate CompletableItem condition.
  // Both point to the same pickup even when questItems omits the document.
  const targets = new Set<string>();
  for (const { condition, item } of objectives) {
    if (
      item &&
      (condition.conditionType === 'CompletableItem' || (regular.items[item] && pve.items[item]))
    )
      targets.add(item);
  }
  return targets;
}

async function mapLocations(
  maps: JsonRecord[],
  pve: Feed,
  names: JsonRecord,
  targets: Set<string>
) {
  const locations: LocationIndex = {};
  for (const map of maps) {
    const name = names[map.name];
    if (!name || pve.maps[map.id]?.nameId !== map.nameId)
      throw new Error('Unmatched PvP/PvE map ' + map.id);
    const data = await loot(map.nameId.toLowerCase());
    for (const { item, location } of collectPoints(
      { id: map.id, name },
      fixedSpawns(data),
      targets,
      mapBounds(map)
    )) {
      (locations[item] ??= []).push(location);
    }
  }
  return locations;
}

function checkTemplate(o: Objective, templates: Map<string, JsonRecord>) {
  const match = templates
    .get(o.sourceQuestId)
    ?.conditions?.AvailableForFinish?.find((c: JsonRecord) => c.id === o.id);
  if (!match) return 'missing';
  if (o.condition.conditionType !== match.conditionType || pickupId(match) !== o.item)
    return 'conflict';
  const gates = (c: JsonRecord) =>
    c.visibilityConditions?.map((g: JsonRecord) => [g.conditionType, g.target]).sort();
  return JSON.stringify(gates(o.condition)) === JSON.stringify(gates(match))
    ? 'matched'
    : 'conflict';
}

function disposition(
  o: Objective,
  targets: Set<string>,
  locations: LocationIndex,
  known: Set<string>
) {
  if (o.triggers.length) return 'unresolved-trigger';
  if (!o.item)
    return o.condition.conditionType === 'FindItem'
      ? 'quantity-or-alternatives'
      : 'other-condition';
  if (!targets.has(o.item)) return 'non-quest-item';
  if (!locations[o.item]) return 'no-fixed-spawn';
  return markerData(o.condition, locations[o.item], known) ? 'mapped' : 'unresolved-visibility';
}

export async function auditStoryLocations(reference: JsonRecord[]) {
  const objectives = candidates(reference);
  const [regular, pve, seasonal, names, spt] = await Promise.all([
    sources('regular'),
    sources('pve'),
    sources('pvp-season'),
    feed('regular/maps_en'),
    sptQuests(),
  ]);
  const templates = indexQuests(spt);
  const known = new Set(objectives.map((o) => o.id));
  if (!known.size || known.size !== objectives.length)
    throw new Error('Missing or ambiguous storyline IDs');
  const targets = pickupTargets(objectives, regular, pve);
  const maps = Object.values<JsonRecord>(regular.maps).sort((a, b) => a.id.localeCompare(b.id));
  const locations = await mapLocations(maps, pve, names, targets);
  const feeds = [regular, pve, seasonal];
  const triggers = [...new Set(objectives.flatMap((o) => o.triggers))];
  const index: LocationIndex = {};
  const rows = objectives.map((objective) => {
    const { chapter, sourceQuestId, id, text, condition, triggers, item, key } = objective;
    const template = checkTemplate(objective, templates);
    const reason =
      template === 'conflict' ? 'spt-conflict' : disposition(objective, targets, locations, known);
    if (reason === 'mapped' && key && item) index[key] = locations[item];
    return {
      chapter,
      sourceQuestId,
      id,
      text,
      template,
      type: condition.conditionType,
      item,
      triggers,
      reason,
      visibility: condition.visibilityConditions?.map((g: JsonRecord) => g.target),
      locations: key ? index[key] : undefined,
    };
  });
  if (!Object.keys(index).length) throw new Error('No story locations found');
  const payload = JSON.stringify(index, null, 2) + '\n';
  const mapped = rows.filter((r) => r.locations);
  const positions = mapped.flatMap((r) =>
    r.locations!.flatMap((l) => l.positions.map((p) => [l.map.id, p.x, p.y, p.z].join('/')))
  );
  const summary = {
    sptRevision,
    sptTemplateMatches: rows.filter((r) => r.template === 'matched').length,
    sptConflicts: rows.filter((r) => r.template === 'conflict').length,
    corroboratedPickups: mapped.filter((r) => r.template === 'matched').length,
    distinctPositions: new Set(positions).size,
    distinctTargets: new Set(mapped.map((r) => r.item)).size,
    withVisibilityGates: mapped.filter((r) => r.visibility?.length).length,
    sha256: digest(payload),
    maps: maps.length,
    objectives: rows.length,
    counts: Object.fromEntries(
      [...new Set(rows.map((r) => r.reason))].map((reason) => [
        reason,
        rows.filter((r) => r.reason === reason).length,
      ])
    ),
    feeds: feeds.map((f) => {
      const zones = Object.values<JsonRecord>(f.tasks).flatMap((task) =>
        Object.values<JsonRecord>(task.objectives ?? {}).flatMap((o) => o.zones ?? [])
      );
      return {
        mode: f.mode,
        triggerMatches: zones
          .filter((z) => triggers.includes(z.id))
          .map((z) => ({ id: z.id, map: z.map })),
        storyQuestMatches: new Set(
          rows.filter((r) => f.tasks[r.sourceQuestId]).map((r) => r.sourceQuestId)
        ).size,
        questItems: [...targets].filter((t) => f.items[t]).length,
      };
    }),
  };
  return { summary, rows, payload };
}

if (isDirectExecution(import.meta.url)) {
  const { summary, rows, payload } = await auditStoryLocations(loadReference());
  mkdirSync('data/eft', { recursive: true });
  writeFileAtomicSync(
    'data/eft/story-location-audit.json',
    JSON.stringify({ summary, rows }, null, 2) + '\n'
  );
  writeFileAtomicSync(indexPath, payload);
  console.log(JSON.stringify(summary, null, 2));
}
