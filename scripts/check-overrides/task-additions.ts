import {
  type OverlayComparisonDetail,
  compareOverlayFields,
} from '../../src/lib/overlay-comparison.js';
import { type TaskData, type TaskAddition } from '../../src/lib/index.js';
import { comparisonTask } from '../../src/lib/task-comparison.js';
import type { TasksByMode } from './gates.js';
import { type EditionData } from './loaders.js';

export type AdditionStatus = 'RESOLVED' | 'MISSING' | 'CHECK';

export type AdditionResult = {
  key: string;
  name: string;
  status: AdditionStatus;
  message: string;
  adopted?: boolean;
  comparison?: OverlayComparisonDetail[];
};

export type EditionTaskReference = {
  editionId: string;
  editionTitle?: string;
  taskId: string;
  kind: 'exclusive' | 'excluded';
};

export function normalizeWikiLink(link?: string): string | undefined {
  if (!link) return undefined;
  const trimmed = link.trim();
  if (!trimmed) return undefined;

  try {
    const parsed = new URL(trimmed);
    const protocol =
      parsed.protocol === 'http:' || parsed.protocol === 'https:' ? 'https:' : parsed.protocol;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname =
      parsed.pathname.replace(/\/+$/, '') === '' ? '/' : parsed.pathname.replace(/\/+$/, '');
    const page = pathname.replace(
      /^\/wiki\/(.)/u,
      (_, first: string) => '/wiki/' + first.toLowerCase()
    );
    return `${protocol}//${host}${page}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function getPrestigeLevel(task: { requiredPrestige?: { prestigeLevel: number } | null }): number {
  return task.requiredPrestige?.prestigeLevel ?? 0;
}

function buildApiIndexes(apiTasks: TaskData[]) {
  const byWikiLink = new Map<string, TaskData[]>();
  const byName = new Map<string, TaskData[]>();
  for (const task of apiTasks) {
    const wikiKey = normalizeWikiLink(task.wikiLink);
    if (wikiKey) byWikiLink.set(wikiKey, [...(byWikiLink.get(wikiKey) ?? []), task]);
    const nameKey = normalizeName(task.name);
    byName.set(nameKey, [...(byName.get(nameKey) ?? []), task]);
  }
  return { byWikiLink, byName };
}

function additionValuesMatch(comparison: OverlayComparisonDetail[]): boolean {
  return comparison.length > 0 && comparison.every((row) => row.status === 'same');
}

function additionRetirementMessage(message: string, identical: boolean): string {
  return identical
    ? `${message}; all supplied values match upstream`
    : `${message}; duplicate addition must become only proven corrections. Differing or unverified values require review before retirement`;
}

function additionComparison(
  result: AdditionResult,
  addition: TaskAddition,
  upstream?: TaskData,
  adopted = false
): AdditionResult {
  const comparison = compareOverlayFields(
    addition,
    upstream ? comparisonTask(upstream) : undefined
  );
  if (!adopted) return { ...result, adopted: false, comparison };
  const identical = additionValuesMatch(comparison);
  return {
    ...result,
    adopted,
    comparison,
    status: identical ? 'RESOLVED' : 'CHECK',
    message: additionRetirementMessage(result.message, identical),
  };
}

function nameAdditionResult(
  key: string,
  addition: TaskAddition,
  matches: TaskData[],
  label: string
): AdditionResult {
  const base = { key, name: addition.name, status: 'CHECK' as const };
  if (matches.length === 1)
    return additionComparison(
      {
        ...base,
        message: `Matched API task '${matches[0].name}' (${matches[0].id}) by ${label} - NEEDS REVIEW`,
      },
      addition,
      matches[0]
    );
  if (matches.length > 1)
    return additionComparison(
      {
        ...base,
        message: `Multiple API tasks share this name${label === 'name only' ? '' : ` and ${label}`} (${matches.map((task) => task.id).join(', ')}) - NEEDS REVIEW`,
      },
      addition
    );
  return additionComparison(
    { ...base, status: 'MISSING', message: 'Still missing from API - STILL NEEDED' },
    addition
  );
}

function prestigeAdditionResult(
  key: string,
  addition: TaskAddition,
  matches: TaskData[],
  prestige: number
): AdditionResult {
  const candidates = matches.filter((task) => getPrestigeLevel(task) === prestige);
  if (candidates.length)
    return nameAdditionResult(key, addition, candidates, `name and requiredPrestige=${prestige}`);
  const available = [...new Set(matches.map(getPrestigeLevel))].sort((a, b) => a - b).join(', ');
  return additionComparison(
    {
      key,
      name: addition.name,
      status: 'MISSING',
      message: `API tasks share this name, but none match requiredPrestige=${prestige} (available: ${available}) - STILL NEEDED`,
    },
    addition
  );
}

function namedAdditionCandidates(
  addition: TaskAddition,
  indexes: ReturnType<typeof buildApiIndexes>
): TaskData[] {
  return indexes.byName.get(normalizeName(addition.name)) ?? [];
}

function unresolvedAddition(
  key: string,
  addition: TaskAddition,
  indexes: ReturnType<typeof buildApiIndexes>
): AdditionResult {
  const matches = namedAdditionCandidates(addition, indexes);
  const prestige = addition.requiredPrestige?.prestigeLevel;
  if (prestige !== undefined && matches.length)
    return prestigeAdditionResult(key, addition, matches, prestige);
  return nameAdditionResult(key, addition, matches, 'name only');
}

function canonicalAdditionTask(
  addition: TaskAddition,
  key: string,
  byId: Map<string, TaskData>
): TaskData | undefined {
  return byId.get(addition.id) ?? byId.get(key);
}

function wikiAdditionCandidates(
  addition: TaskAddition,
  indexes: ReturnType<typeof buildApiIndexes>
): TaskData[] {
  return indexes.byWikiLink.get(normalizeWikiLink(addition.wikiLink) ?? '') ?? [];
}

function indexedAddition(
  key: string,
  addition: TaskAddition,
  byId: Map<string, TaskData>,
  indexes: ReturnType<typeof buildApiIndexes>
): AdditionResult {
  const idMatch = canonicalAdditionTask(addition, key, byId);
  if (idMatch)
    return additionComparison(
      {
        key,
        name: addition.name,
        status: 'RESOLVED',
        message: `Matched API task '${idMatch.name}' (${idMatch.id}) by id`,
      },
      addition,
      idMatch,
      true
    );
  const wikiMatches = wikiAdditionCandidates(addition, indexes);
  if (wikiMatches.length === 1)
    return additionComparison(
      {
        key,
        name: addition.name,
        status: 'RESOLVED',
        message: `Matched API task '${wikiMatches[0].name}' (${wikiMatches[0].id}) by wikiLink`,
      },
      addition,
      wikiMatches[0],
      true
    );
  if (wikiMatches.length > 1)
    return additionComparison(
      {
        key,
        name: addition.name,
        status: 'CHECK',
        message: `Ambiguous wikiLink matches (${wikiMatches.map((task) => task.id).join(', ')}) - NEEDS REVIEW`,
      },
      addition
    );
  return unresolvedAddition(key, addition, indexes);
}

/** Match identities first, then compare every supplied value without equating candidates with adoption. */
export function checkTaskAdditions(
  additions: Record<string, TaskAddition>,
  apiTasks: TaskData[]
): AdditionResult[] {
  const indexes = buildApiIndexes(apiTasks);
  const byId = new Map(apiTasks.map((task) => [task.id, task]));
  return Object.entries(additions).map(([key, addition]) =>
    indexedAddition(key, addition, byId, indexes)
  );
}

export function checkEditionTaskReferences(
  editions: Record<string, EditionData>,
  apiTasks: TaskData[] | TasksByMode
): EditionTaskReference[] {
  const tasks = Array.isArray(apiTasks) ? apiTasks : Object.values(apiTasks).flat();
  const apiTaskIds = new Set(tasks.map((task) => task.id));
  const missing: EditionTaskReference[] = [];

  for (const edition of Object.values(editions)) {
    for (const taskId of edition.exclusiveTaskIds ?? []) {
      if (!apiTaskIds.has(taskId)) {
        missing.push({
          editionId: edition.id,
          editionTitle: edition.title,
          taskId,
          kind: 'exclusive',
        });
      }
    }

    for (const taskId of edition.excludedTaskIds ?? []) {
      if (!apiTaskIds.has(taskId)) {
        missing.push({
          editionId: edition.id,
          editionTitle: edition.title,
          taskId,
          kind: 'excluded',
        });
      }
    }
  }

  return missing;
}
