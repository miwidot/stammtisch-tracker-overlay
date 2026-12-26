import {
  type EntityValidatorConfig,
  fetchMapValidationData,
  loadJson5File,
  SUPPORTED_GAME_MODES,
  mergeMapOverrides,
  printProgress,
  validateMapOverrides,
  validateModeMapOverrides,
  type GameMode,
  type EndpointCache,
  fetchItemValidationSnapshot,
  fetchRawEntities,
  printSuccess,
  validateEntityOverrides,
  validateEntityAdditions,
  type TaskAddition,
  checkStoryChapterIntegrity,
  type TaskData,
  checkTaskSuppressionStaleness,
} from '../../src/lib/index.js';
import { srcDir, loadStoryReferences, loadModeTaskAdditions, loadOptional } from './loaders.js';
import { type GateCounts, type TasksByMode } from './gates.js';
import { join } from 'path';
import { existsSync } from 'fs';
import {
  type EntityModeEvidence,
  aggregateEntityRetirement,
} from '../../src/lib/entity-retirement.js';
import {
  printEntityResults,
  printStoryChapterIssues,
  printSuppressionResults,
} from './render-entities.js';
import { comparisonRecords } from '../../src/lib/comparison-records.js';

/** Entity types checked generically, with their API endpoint and field semantics. */
type EntityCheckSpec = {
  label: string;
  /** Path under src/ */
  segments: string[];
  /** Endpoint path segment on json.tarkov.dev */
  endpoint: string;
  /** Key inside the response `data` holding the collection, if nested */
  collectionKey?: string;
  config?: EntityValidatorConfig;
};

const ENTITY_OVERRIDE_SPECS: EntityCheckSpec[] = [
  {
    label: 'items',
    segments: ['overrides', 'items.json5'],
    endpoint: 'items',
    collectionKey: 'items',
  },
  {
    label: 'traders',
    segments: ['overrides', 'traders.json5'],
    endpoint: 'traders',
  },
  {
    label: 'hideout',
    segments: ['overrides', 'hideout.json5'],
    endpoint: 'hideout',
    // The hideout endpoint keys stations directly under `data`, with no
    // wrapping collection key.
  },
];

const ENTITY_ADDITION_SPECS: EntityCheckSpec[] = [
  {
    label: 'itemsAdd',
    segments: ['additions', 'itemsAdd.json5'],
    endpoint: 'items',
    collectionKey: 'items',
  },
  {
    label: 'craftsAdd',
    segments: ['additions', 'craftsAdd.json5'],
    endpoint: 'crafts',
    // The crafts endpoint returns the collection directly under `data` as a
    // top-level array (no wrapping collection key).
  },
];

/** Audit the effective map patches after shared/mode merging (arrays replace). */
export async function checkMapData(
  sourceDir = srcDir,
  fetchData = fetchMapValidationData
): Promise<GateCounts> {
  const sharedPath = join(sourceDir, 'overrides', 'maps.json5');
  const shared = existsSync(sharedPath)
    ? loadJson5File<Record<string, Record<string, unknown>>>(sharedPath)
    : {};
  let actionable = 0;
  let staleProblems = 0;
  const sharedEvidence: EntityModeEvidence[] = [];
  for (const mode of SUPPORTED_GAME_MODES) {
    const modePath = join(sourceDir, 'overrides', 'modes', mode, 'maps.json5');
    const modeOverrides = existsSync(modePath)
      ? loadJson5File<Record<string, Record<string, unknown>>>(modePath)
      : {};
    const effective = mergeMapOverrides(shared, modeOverrides);
    if (Object.keys(effective).length === 0) continue;
    printProgress(`Fetching ${mode} maps from tarkov.dev API...`);
    const { maps, translations } = await fetchData(mode);
    sharedEvidence.push({ mode, results: validateMapOverrides(shared, maps, translations) });
    const report = printEntityResults(
      `${mode} maps`,
      `modes/${mode}/maps`,
      validateModeMapOverrides(modeOverrides, shared, maps, translations)
    );
    actionable += report.errors;
    staleProblems += report.stale;
  }
  if (Object.keys(shared).length) {
    const report = printEntityResults(
      'shared maps (all modes)',
      'shared maps',
      aggregateEntityRetirement(sharedEvidence, SUPPORTED_GAME_MODES)
    );
    actionable += report.errors;
    staleProblems += report.stale;
  }
  return { actionable, staleProblems, upstreamProblems: 0 };
}

export async function checkEntityData(
  sourceDir = srcDir,
  itemIdsByMode?: Partial<Record<GameMode, ReadonlySet<string>>>,
  cache?: EndpointCache
): Promise<GateCounts> {
  let actionable = 0;
  let staleProblems = 0;
  const loadEntitySource = (spec: EntityCheckSpec) => {
    const file = join(sourceDir, ...spec.segments);
    return existsSync(file) ? loadJson5File<Record<string, unknown>>(file) : {};
  };
  // Prestige only exists in upstream regular mode, so its overlay is scoped
  // to modes.regular rather than being applied to pve/pvp-season.
  const prestigeSpec: EntityCheckSpec = {
    label: 'regular prestige',
    segments: ['overrides', 'modes', 'regular', 'prestige.json5'],
    endpoint: 'tasks',
    collectionKey: 'prestige',
    config: {
      identityFields: ['prestigeLevel'],
      additiveFields: ['storyRequirements'],
      keyedFields: ['conditions'],
    },
  };

  // Entity types that previously had no validator at all. Memoize by
  // endpoint and collection so specs that share one endpoint but select
  // different collections cannot reuse an incompatible response.
  const entityCache = new Map<string, Promise<Map<string, Record<string, unknown>>>>();
  const getEntities = (mode: GameMode, spec: EntityCheckSpec) => {
    const key = `${mode}/${spec.endpoint}/${spec.collectionKey ?? ''}`;
    let pending = entityCache.get(key);
    if (!pending) {
      pending =
        spec.endpoint === 'items'
          ? fetchItemValidationSnapshot(mode, cache).then(({ items, data }) => {
              if (itemIdsByMode) {
                const records = comparisonRecords(data.items, `${mode}/items`);
                itemIdsByMode[mode] = new Set(records.map(({ id }) => id as string));
              }
              return items;
            })
          : fetchRawEntities(mode, spec.endpoint, spec.collectionKey, cache);
      entityCache.set(key, pending);
    }
    return pending;
  };

  const prestigeOverrides = loadEntitySource(prestigeSpec);
  if (Object.keys(prestigeOverrides).length > 0) {
    printProgress('Fetching regular prestige data from tarkov.dev API...');
    const apiEntities = await getEntities('regular', prestigeSpec);
    printSuccess(`Fetched ${apiEntities.size} regular prestige record(s)\n`);
    const report = printEntityResults(
      prestigeSpec.label,
      'src/overrides/modes/regular/prestige.json5',
      validateEntityOverrides(prestigeOverrides, apiEntities, prestigeSpec.config)
    );
    actionable += report.errors;
    staleProblems += report.stale;
  }

  for (const spec of ENTITY_OVERRIDE_SPECS) {
    const entityOverrides = loadEntitySource(spec);
    const relPath = `src/${spec.segments.join('/')}`;
    if (Object.keys(entityOverrides).length === 0) {
      const report = printEntityResults(spec.label, relPath, []);
      actionable += report.errors;
      staleProblems += report.stale;
      continue;
    }
    const evidence: EntityModeEvidence[] = [];
    for (const mode of SUPPORTED_GAME_MODES) {
      printProgress(`Fetching ${mode} ${spec.label} data from tarkov.dev API...`);
      const apiEntities = await getEntities(mode, spec);
      printSuccess(`Fetched ${apiEntities.size} ${mode} ${spec.label} record(s)\n`);
      const entityResults = validateEntityOverrides(entityOverrides, apiEntities, spec.config);
      evidence.push({ mode, results: entityResults });
    }
    const report = printEntityResults(
      `${spec.label} (all modes)`,
      relPath,
      aggregateEntityRetirement(evidence, SUPPORTED_GAME_MODES)
    );
    actionable += report.errors;
    staleProblems += report.stale;
  }

  for (const spec of ENTITY_ADDITION_SPECS) {
    const entityAdditions = loadEntitySource(spec);
    const relPath = `src/${spec.segments.join('/')}`;
    if (Object.keys(entityAdditions).length === 0) {
      printEntityResults(spec.label, relPath, []);
      continue;
    }
    const evidence: EntityModeEvidence[] = [];
    for (const mode of SUPPORTED_GAME_MODES) {
      printProgress(`Fetching ${mode} ${spec.label} data from tarkov.dev API...`);
      const apiEntities = await getEntities(mode, spec);
      printSuccess(`Fetched ${apiEntities.size} ${mode} record(s)\n`);
      evidence.push({ mode, results: validateEntityAdditions(entityAdditions, apiEntities) });
    }
    const report = printEntityResults(
      `${spec.label} (all modes)`,
      relPath,
      aggregateEntityRetirement(evidence, SUPPORTED_GAME_MODES)
    );
    actionable += report.errors;
    staleProblems += report.stale;
  }

  return { actionable, staleProblems, upstreamProblems: 0 };
}

function addAdditionIds(ids: Set<string>, additions: Record<string, TaskAddition>): void {
  for (const [key, addition] of Object.entries(additions)) {
    ids.add(key);
    if (typeof addition.id === 'string') ids.add(addition.id);
  }
}

function knownStoryQuestIds(apiTasksByMode: TasksByMode, additions: Record<string, TaskAddition>) {
  const reference = loadStoryReferences();
  if (!reference) return undefined;
  const ids = reference.questIds;
  for (const mode of SUPPORTED_GAME_MODES) {
    for (const task of apiTasksByMode[mode] ?? []) ids.add(task.id);
    addAdditionIds(ids, loadModeTaskAdditions(mode));
  }
  addAdditionIds(ids, additions);
  return reference;
}

export function checkStoryData(
  apiTasksByMode: TasksByMode,
  additions: Record<string, TaskAddition>
): GateCounts {
  const storyChapters = loadOptional('additions', 'storyChapters.json5');
  if (Object.keys(storyChapters).length === 0)
    return { actionable: 0, staleProblems: 0, upstreamProblems: 0 };
  // Story quests are absent upstream: without the local reference only internal consistency is checkable.
  const known = knownStoryQuestIds(apiTasksByMode, additions);
  const { errors } = printStoryChapterIssues(
    checkStoryChapterIntegrity(storyChapters, known?.questIds, known?.chapterIds),
    !known ? 'none' : known.chapterIds.size ? 'full' : 'partial'
  );
  return { actionable: errors, staleProblems: 0, upstreamProblems: 0 };
}

export function checkSuppressions(apiTasks: TaskData[], apiTasksByMode: TasksByMode): GateCounts {
  let actionable = 0;
  // Suppressions hide real upstream quirks; a dead one hides future problems.
  const suppressions = loadOptional('suppressions', 'tasks.json5');
  if (Object.keys(suppressions).length > 0) {
    // A suppression may target a mode-exclusive task (e.g. a PvE-only quest),
    // so resolve IDs against every mode rather than regular alone - otherwise
    // a live suppression would be reported as stale.
    const allModeTasks = SUPPORTED_GAME_MODES.flatMap(
      (mode) => apiTasksByMode[mode] ?? (mode === 'regular' ? apiTasks : [])
    );
    // A stale suppression is a dead overlay entry (overlay inconsistency), so
    // it counts toward the --strict gate alongside the other checks.
    actionable += printSuppressionResults(
      checkTaskSuppressionStaleness(suppressions, allModeTasks)
    ).stale;
  }

  return { actionable, staleProblems: 0, upstreamProblems: 0 };
}
