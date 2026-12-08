#!/usr/bin/env tsx
/**
 * Validation script to check if overlay corrections are still needed
 *
 * This script queries the tarkov.dev API and compares current API data
 * with our overlay corrections to determine which overrides are still
 * necessary and which have been fixed upstream.
 *
 * Usage:
 *   npm run check-overrides
 *   npm run check-overrides -- --fail-on-stale
 *   npm run check-overrides -- --strict --fail-on-upstream
 *
 * Flags (all off by default; without them the script only reports):
 *   --strict            Fail when the overlay is inconsistent or data is being
 *                       served incorrectly (see `actionable` in main()). CI enables this.
 *   --fail-on-stale     Fail when the overlay carries data tarkov.dev now
 *                       supplies itself. This is what CI runs.
 *   --fail-on-upstream  Fail on upstream data-quality regressions. Off by
 *                       default and deliberately NOT part of the CI gate: these
 *                       problems originate in tarkov.dev's data, so no
 *                       contributor can fix one, and gating PRs on it would
 *                       block every merge until upstream repaired their data.
 *                       Intended for the scheduled monitoring job, which opens
 *                       an issue instead of failing a PR. The diagnostic is
 *                       always printed regardless of this flag.
 *
 * Exit codes:
 *   0 - Ran to completion with no problem that an enabled gate fails on
 *   1 - Error occurred during validation (network, parse, unexpected throw)
 *   2 - Overlay inconsistency / data served incorrectly  (--strict)
 *   3 - Overlay carries data now supplied upstream       (--fail-on-stale)
 *   4 - Upstream data-quality regression                 (--fail-on-upstream)
 *
 * When more than one gate would fail, every applicable summary is printed and
 * the most specific classification wins: 4 (upstream's problem) before
 * 2 (our overlay is wrong) before 3 (our overlay is merely redundant).
 */

import {
  referenceDirectory,
  resolveReferenceDirectory,
  resolveReferenceFile,
} from './local-reference.js';
import {
  compareOverlayFields,
  type OverlayComparisonDetail,
} from '../src/lib/overlay-comparison.cjs';
import { checkAdditionContracts } from './check-addition-contracts.js';
import {
  comparisonRecords,
  mergeTaskOverride,
  validObjectiveCollection,
} from '../src/lib/tarkov-api-shared.cjs';
import { objectiveRemovalConflicts } from '../src/lib/task-validator.js';
import {
  aggregateEntityRetirement,
  type EntityModeEvidence,
} from '../src/lib/entity-retirement.js';
import { comparisonTask, type ComparisonTaskData } from '../src/lib/task-comparison.cjs';
import { join } from 'path';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { assertComparisonCoverage } from '../src/lib/comparison-coverage.js';
import { checkSupplements } from './check-supplements.js';
import {
  getProjectPaths,
  isDirectExecution,
  loadJson5File,
  loadAllJson5FromDir,
  colors,
  icons,
  bold,
  dim,
  printHeader,
  printProgress,
  printSuccess,
  printError,
  formatCountLabel,
  printCountSection,
  fetchTasksWithRequirementCounts,
  fetchLocaleBundle,
  fetchRawEntities,
  fetchItemValidationSnapshot,
  fetchMapValidationData,
  validateMapOverrides,
  validateModeMapOverrides,
  mergeMapOverrides,
  SUPPORTED_GAME_MODES,
  validateAllOverrides,
  validateLocaleOverrides,
  validateDivergences,
  categorizeDivergenceResults,
  loadDivergenceRegistry,
  validateEntityOverrides,
  validateEntityAdditions,
  categorizeEntityResults,
  checkStoryChapterIntegrity,
  checkTaskSuppressionStaleness,
  categorizeResults,
  type TaskOverride,
  type TaskAddition,
  type TaskData,
  type TaskDataWithRequirementCounts,
  type GameMode,
  type ValidationResult,
  type ValidationDetail,
  type LocaleOverlay,
  type LocaleValidationResult,
  type LocaleVerdict,
  type TaskDivergence,
  type DivergenceResult,
  type EntityValidationResult,
  type EntityValidatorConfig,
  type StoryChapterIssue,
  type SuppressionStaleness,
} from '../src/lib/index.js';
import {
  loadEftTasks,
  detectReferenceMode,
  crossCheckOverrides,
  type CrossCheckEntry,
} from './eft-compare.js';

const { srcDir, rootDir } = getProjectPaths();

/**
 * Load task overrides from source file
 */
function loadTaskOverrides(): Record<string, TaskOverride> {
  const filePath = join(srcDir, 'overrides', 'tasks.json5');
  return loadJson5File<Record<string, TaskOverride>>(filePath);
}

/**
 * Load task additions from source file
 */
function loadTaskAdditions(): Record<string, TaskAddition> {
  const filePath = join(srcDir, 'additions', 'tasksAdd.json5');
  return loadJson5File<Record<string, TaskAddition>>(filePath);
}

type EditionData = {
  id: string;
  title?: string;
  exclusiveTaskIds?: string[];
  excludedTaskIds?: string[];
};

/**
 * Load mode-specific JSON5 file from src/, returning {} when missing.
 */
function loadModeFile<T>(relPath: string): Record<string, T> {
  const filePath = join(srcDir, relPath);
  if (!existsSync(filePath)) return {};
  return loadJson5File<Record<string, T>>(filePath);
}

const loadModeTaskOverrides = (mode: GameMode) =>
  loadModeFile<TaskOverride>(join('overrides', 'modes', mode, 'tasks.json5'));

const loadModeTaskAdditions = (mode: GameMode) =>
  loadModeFile<TaskAddition>(join('additions', 'modes', mode, 'tasksAdd.json5'));

/**
 * Load edition additions from source file
 */
function loadEditions(): Record<string, EditionData> {
  const filePath = join(srcDir, 'additions', 'editions.json5');
  return loadJson5File<Record<string, EditionData>>(filePath);
}

/**
 * Load an optional src/ JSON5 file, returning {} when it does not exist.
 *
 * Several override files ship as comment-only templates, so a missing or empty
 * file is normal and must not be treated as an error.
 */
function loadOptional<T = unknown>(...segments: string[]): Record<string, T> {
  const filePath = join(srcDir, ...segments);
  if (!existsSync(filePath)) return {};
  return loadJson5File<Record<string, T>>(filePath);
}

/** Load the mode-divergence registry (tooling-only; never built into dist). */
const loadDivergences = () => loadDivergenceRegistry(join(srcDir, 'divergences', 'tasks.json5'));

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

const STATUS_ICONS: Record<ValidationResult['status'], string> = {
  NEEDED: icons.warning,
  FIXED: icons.success,
  REMOVED_FROM_API: icons.trash,
  NOT_FOUND: icons.error,
};

const DETAIL_COLORS: Record<ValidationDetail['status'], string> = {
  needed: colors.yellow,
  check: colors.yellow,
  fixed: colors.green,
  info: colors.cyan,
};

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
    return `${protocol}//${host}${pathname}`.toLowerCase();
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function getPrestigeLevel(task: { requiredPrestige?: { prestigeLevel: number } | null }): number {
  return task.requiredPrestige?.prestigeLevel ?? 0;
}

/** Count of trader requirements by semantic type. */
export type RequirementTypeCounts = { level: number; reputation: number };

/**
 * Count trader requirements by semantic type for a task list.
 *
 * Exported for tests; `check-overrides` prints this per game mode so the
 * level/reputation split is visible (issue #274 acceptance: "CI reports
 * requirement counts by semantic type and mode").
 */
export function countRequirementTypes(tasks: TaskData[]): RequirementTypeCounts {
  const counts: RequirementTypeCounts = { level: 0, reputation: 0 };
  for (const task of tasks) {
    for (const req of task.traderRequirements ?? []) {
      if (req.requirementType === 'level') counts.level += 1;
      else if (req.requirementType === 'reputation') counts.reputation += 1;
    }
  }
  return counts;
}

export type ValidationExitCode = 0 | 2 | 3 | 4;

export type ValidationGateCounts = {
  strict: boolean;
  failOnStale: boolean;
  /** Opt-in; see the `--fail-on-upstream` note in this file's header. */
  failOnUpstream: boolean;
  actionable: number;
  staleProblems: number;
  upstreamProblems: number;
};

/**
 * Select the exit code for the validation gates.
 *
 * Upstream data-quality regressions take precedence because they are distinct
 * from overlay inconsistencies and stale overlay fields: they describe a problem
 * in tarkov.dev's data rather than in ours. They are gated behind their own
 * opt-in flag so that a regression nobody here can fix cannot block every PR;
 * the caller prints the diagnostic either way.
 */
export function getValidationExitCode({
  strict,
  failOnStale,
  failOnUpstream,
  actionable,
  staleProblems,
  upstreamProblems,
}: ValidationGateCounts): ValidationExitCode {
  if (failOnUpstream && upstreamProblems > 0) return 4;
  if (strict && actionable > 0) return 2;
  if (failOnStale && staleProblems > 0) return 3;
  return 0;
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
  apiTasks: TaskData[]
): EditionTaskReference[] {
  const apiTaskIds = new Set(apiTasks.map((task) => task.id));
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

/**
 * Print validation results for all tasks
 */
type ResultPrintOptions = {
  titlePrefix?: string;
  overridePath?: string;
};

function printResults(
  results: ValidationResult[],
  options: ResultPrintOptions = {}
): { obsoleteEntries: number; staleFields: number } {
  const title = options.titlePrefix
    ? `${options.titlePrefix} OVERLAY VALIDATION REPORT`
    : 'OVERLAY VALIDATION REPORT';
  const overridePath = options.overridePath ?? 'src/overrides/tasks.json5';

  printHeader(title);

  // Print details for each task
  for (const result of results) {
    const icon = STATUS_ICONS[result.status];
    console.log(`${bold(result.name)} ${dim(`(${result.id})`)} : ${icon}`);

    for (const row of result.comparison ?? []) {
      console.log(`   ${row.field}: ${row.status.toUpperCase()} - ${row.reason}`);
    }
    for (const detail of result.details) {
      const color = DETAIL_COLORS[detail.status];
      console.log(`   ${color}${detail.message}${colors.reset}`);
    }
    console.log();
  }

  // Print summary
  printHeader(options.titlePrefix ? `${options.titlePrefix} SUMMARY` : 'SUMMARY');

  const { stillNeeded, fixed, removedFromApi } = categorizeResults(results);
  const line = (r: ValidationResult) => `${r.name} (${r.id})`;

  printCountSection(
    'Not redundant; correctness requires supporting evidence',
    'yellow',
    stillNeeded.map(line),
    icons.warning
  );
  printCountSection('Fixed in API, can remove', 'yellow', fixed.map(line), icons.sync);

  // Fully fixed and removed entries are already counted as obsolete below.
  // Count field-level staleness only inside entries that still need at least
  // one override, so each removable unit contributes exactly once.
  const staleFields = stillNeeded.flatMap((result) =>
    result.details
      .filter((detail) => detail.status === 'fixed')
      .map((detail) => `${result.name} (${result.id}) ${detail.field}: ${detail.message}`)
  );
  printCountSection(
    'Individual fields fixed upstream (remove from otherwise-needed entries)',
    'yellow',
    staleFields,
    icons.sync
  );
  printCountSection(
    'Removed from API, delete from overlay',
    'red',
    removedFromApi.map(line),
    icons.trash
  );

  // Print recommendation
  const obsoleteCount = fixed.length + removedFromApi.length;
  if (obsoleteCount > 0) {
    console.log(`${bold('RECOMMENDATION')} : ${icons.lightbulb}`);
    console.log(`   Update ${overridePath} to remove ${obsoleteCount} obsolete override(s)`);
    console.log();
  }

  return { obsoleteEntries: obsoleteCount, staleFields: staleFields.length };
}

const ADDITION_ICONS: Record<AdditionStatus, string> = {
  RESOLVED: icons.success,
  CHECK: icons.warning,
  MISSING: icons.warning,
};

const ADDITION_COLORS: Record<AdditionStatus, string> = {
  RESOLVED: colors.green,
  CHECK: colors.yellow,
  MISSING: colors.yellow,
};

function printAdditionResults(
  results: AdditionResult[],
  titlePrefix?: string
): { resolved: number } {
  const checkTitle = titlePrefix ? `${titlePrefix} ADDITIONS CHECK` : 'ADDITIONS CHECK';
  const summaryTitle = titlePrefix ? `${titlePrefix} ADDITIONS SUMMARY` : 'ADDITIONS SUMMARY';

  printHeader(checkTitle);

  for (const result of results) {
    const icon = ADDITION_ICONS[result.status];
    const color = ADDITION_COLORS[result.status];
    console.log(`${bold(result.name)} ${dim(`(${result.key})`)} : ${icon}`);
    console.log(`   ${color}${result.message}${colors.reset}`);
    for (const detail of result.comparison ?? []) {
      console.log(`   ${detail.field}: ${detail.status.toUpperCase()} - ${detail.reason}`);
    }
    console.log();
  }

  const byStatus = (status: AdditionStatus) =>
    results.filter((r) => r.status === status).map((r) => `${r.name} (${r.key})`);

  printHeader(summaryTitle);

  printCountSection(
    'Resolved in API (remove from tasksAdd)',
    'green',
    byStatus('RESOLVED'),
    icons.success
  );
  printCountSection('Still missing from API', 'yellow', byStatus('MISSING'), icons.warning);
  printCountSection(
    'Needs review (identity, value or ambiguous name matches)',
    'yellow',
    byStatus('CHECK'),
    icons.sync
  );

  return {
    resolved: results.filter((result) => result.adopted || result.status === 'RESOLVED').length,
  };
}

function printEditionReferenceResults(missing: EditionTaskReference[]): void {
  printHeader('EDITION EXCLUSIONS CHECK');

  if (missing.length === 0) {
    console.log(`All edition task references exist in API : ${icons.success}\n`);
    return;
  }

  console.log(
    `${formatCountLabel('Missing edition task references (review)', missing.length, 'yellow')} : ${icons.warning}`
  );
  for (const entry of missing) {
    const title = entry.editionTitle ?? entry.editionId;
    console.log(`  - ${title} (${entry.editionId}) ${entry.kind} task ID ${entry.taskId}`);
  }
  console.log();
}

const LOCALE_VERDICT_ORDER: LocaleVerdict[] = ['STALE', 'REMOVED', 'NEEDED', 'UNVERIFIABLE'];

const LOCALE_VERDICT_META: Record<
  LocaleVerdict,
  { icon: string; color: keyof typeof colors; label: string }
> = {
  STALE: {
    icon: icons.sync,
    color: 'yellow',
    label: 'Bundle fixed upstream, can remove',
  },
  REMOVED: {
    icon: icons.trash,
    color: 'red',
    label: 'Entity removed from API, delete from overlay',
  },
  NEEDED: {
    icon: icons.success,
    color: 'green',
    label: 'Bundle still broken, override required',
  },
  UNVERIFIABLE: {
    icon: icons.info,
    color: 'cyan',
    label: 'Overlay-authored (storyChapters), cannot verify',
  },
};

export function printLocaleResults(locale: string, results: LocaleValidationResult[]): void {
  printHeader(`LOCALE OVERRIDES CHECK (${locale})`);

  for (const verdict of LOCALE_VERDICT_ORDER) {
    const subset = results.filter((r) => r.verdict === verdict);
    const meta = LOCALE_VERDICT_META[verdict];
    console.log(`${formatCountLabel(meta.label, subset.length, meta.color)} : ${meta.icon}`);
    for (const r of subset) {
      console.log(`  - ${r.entityType}/${r.entityId} ${bold(r.field)}`);
      if (r.overrideValue !== undefined) {
        console.log(`      override: ${r.overrideValue}`);
        console.log(`      bundle:   ${r.bundleValue ?? dim('(not found)')}`);
      }
      console.log(`      ${dim(r.message)}`);
    }
    if (subset.length === 0) console.log(`  ${dim('None')}`);
    console.log();
  }

  const obsolete = results.filter((r) => r.verdict === 'STALE' || r.verdict === 'REMOVED').length;
  if (obsolete > 0) {
    console.log(`${bold('RECOMMENDATION')} : ${icons.lightbulb}`);
    console.log(
      `   Update src/overrides/locales/${locale}.json5 to remove ${obsolete} obsolete patch(es)`
    );
    console.log();
  }
}

/**
 * Check every locale override file against the live tarkov.dev bundles for the
 * same locale. Locale bundles are shared across game modes, but the entities
 * they translate are not: a PvE ZONE task exists only in the `pve` bundle. Every
 * supported mode is therefore fetched and consulted before a patch is reported
 * as removed.
 */
async function checkLocaleOverrides(): Promise<number> {
  const localesDir = join(srcDir, 'overrides', 'locales');
  const localeOverrides = loadAllJson5FromDir(localesDir);
  const locales = Object.keys(localeOverrides).sort();
  if (locales.length === 0) return 0;

  let stale = 0;
  for (const locale of locales) {
    printProgress(`Fetching ${locale} locale bundles from tarkov.dev...`);
    const bundles = await Promise.all(
      SUPPORTED_GAME_MODES.map((mode) => fetchLocaleBundle(mode, locale))
    );
    printSuccess(`Fetched ${locale} bundle for ${SUPPORTED_GAME_MODES.length} mode(s)\n`);

    const results = validateLocaleOverrides(
      locale,
      localeOverrides[locale] as LocaleOverlay,
      bundles
    );
    printLocaleResults(locale, results);
    stale += results.filter(
      (result) => result.verdict === 'STALE' || result.verdict === 'REMOVED'
    ).length;
  }
  return stale;
}

/**
 * Cross-check objective overrides against the local quest reference file
 * (authoritative source). The API-only validator can only say "override differs
 * from API", which it treats as "still needed" - it cannot tell when the
 * override itself is wrong. The reference file adjudicates objective counts.
 * Missing reference coverage is reported explicitly.
 */
function mergeReferenceOverrides(
  groups: Array<{ overrides: Record<string, TaskOverride> }>
): Record<string, TaskOverride> {
  const merged: Record<string, TaskOverride> = {};
  for (const { overrides } of groups) {
    for (const [id, patch] of Object.entries(overrides)) {
      const previous = merged[id] ?? {};
      const objectives = { ...previous.objectives };
      for (const [objectiveId, objective] of Object.entries(patch.objectives ?? {})) {
        objectives[objectiveId] = { ...objectives[objectiveId], ...objective };
      }
      merged[id] = { ...previous, ...patch, objectives };
    }
  }
  return merged;
}

function printReferenceModeCoverage(
  refMode: GameMode | null,
  skipped: Array<{ label: string }>
): void {
  if (refMode) {
    console.log(dim(`  (reference mode: ${refMode})`));
    for (const g of skipped) {
      console.log(dim(`  (skipping ${g.label} overrides: reference is ${refMode})`));
    }
  } else {
    console.log(
      dim('  (UNVERIFIED reference mode; base comparison is diagnostic only, not gated)')
    );
  }
  console.log();
}

export function printReferenceCrossCheck(
  groups: Array<{ label: string; overrides: Record<string, TaskOverride> }>,
  eftDir = resolveReferenceDirectory(referenceDirectory(rootDir), rootDir)
): number {
  const eftTasks = loadEftTasks(eftDir);
  if (!eftTasks) {
    console.log(
      'UNVERIFIED: local quest reference unavailable; upstream differences do not prove corrections are correct.'
    );
    return 0;
  }

  printHeader('REFERENCE CROSS-CHECK');

  // The reference file is mode-specific. 'base' overrides are mode-agnostic and
  // always comparable; a mode-specific group is only valid to cross-check when
  // it matches the reference's mode, otherwise it produces false conflicts.
  const refMode = detectReferenceMode(eftDir);
  const applicable = groups.filter((g) => g.label === 'base' || g.label === refMode);
  const skipped = groups.filter((g) => !applicable.includes(g));
  printReferenceModeCoverage(refMode, skipped);

  const countConflicts: CrossCheckEntry[] = [];
  const descConflicts: CrossCheckEntry[] = [];
  const unverifiable: CrossCheckEntry[] = [];
  let confirmed = 0;

  const effective = mergeReferenceOverrides([
    ...applicable.filter((group) => group.label === 'base'),
    ...applicable.filter((group) => group.label !== 'base'),
  ]);
  for (const entry of crossCheckOverrides(effective, eftTasks)) {
    if (entry.verdict === 'CONFLICTS_REFERENCE') {
      (entry.field === 'count' ? countConflicts : descConflicts).push(entry);
    } else if (entry.verdict === 'NO_REFERENCE_DATA') unverifiable.push(entry);
    else confirmed += 1;
  }

  const printConflict = (c: CrossCheckEntry): void => {
    console.log(`  - ${c.taskId} / ${c.objectiveId} (${c.field})`);
    console.log(`      override: ${colors.red}${c.override}${colors.reset}`);
    console.log(`      reference: ${colors.green}${c.reference}${colors.reset}`);
  };

  // Numeric (count) overrides are an exact signal: disagreeing with the
  // reference almost always means the override is wrong.
  console.log(
    `${formatCountLabel(
      'Count overrides that CONFLICT with the reference (likely wrong)',
      countConflicts.length,
      'red'
    )} : ${icons.error}`
  );
  countConflicts.forEach(printConflict);
  if (countConflicts.length === 0) console.log(`  ${dim('None')}`);
  console.log();

  // Description wording is intentionally rephrased by tarkov.dev and by some
  // overrides (e.g. fixing a localization bug), so a text mismatch is not by
  // itself proof the override is wrong - flag it for review, don't condemn it.
  console.log(
    `${formatCountLabel(
      'Description overrides that differ from the reference (review - wording may intentionally differ)',
      descConflicts.length,
      'yellow'
    )} : ${icons.warning}`
  );
  descConflicts.forEach(printConflict);
  if (descConflicts.length === 0) console.log(`  ${dim('None')}`);
  console.log();

  console.log(
    `${formatCountLabel('Overrides confirmed by the reference', confirmed, 'green')} : ${icons.success}`
  );
  console.log();

  console.log(
    `${formatCountLabel(
      "Objective overrides the reference can't adjudicate",
      unverifiable.length,
      'cyan'
    )} : ${icons.info}`
  );
  console.log();
  return refMode ? countConflicts.length : 0;
}

/**
 * Report upstream trader-requirement counts by semantic type and mode.
 *
 * Surfaces the level/reputation split so a consumer's requirement evaluation
 * can be kept in sync with the discriminated upstream schema, and reports how
 * many requirements arrive without a merge identity (issue #276).
 *
 * Takes one snapshot per mode rather than parallel task/count maps so a mode
 * cannot be present in one and absent from the other.
 *
 * @returns the number of upstream requirements lacking a merge ID, summed across
 *   modes. The adapter mints a synthetic `overlay.*` ID for these, which keeps
 *   consumers working but is the same shape our own additions use, so a silent
 *   collision is possible. The caller always prints the diagnostic and gates on
 *   it only under the opt-in `--fail-on-upstream` (exit 4), because nothing in
 *   this repository can fix an upstream data problem.
 */
function printRequirementTypeCounts(
  snapshotsByMode: Partial<Record<GameMode, TaskDataWithRequirementCounts>>
): { missingRequirementIds: number } {
  printHeader('TRADER REQUIREMENT TYPE COUNTS (UPSTREAM)');
  const missing: string[] = [];
  let missingRequirementIds = 0;

  for (const mode of SUPPORTED_GAME_MODES) {
    const snapshot = snapshotsByMode[mode];
    if (!snapshot) continue;
    const counts = countRequirementTypes(snapshot.tasks);
    const ids = snapshot.traderRequirementIds;
    console.log(
      `  ${mode}: ${counts.level} level, ${counts.reputation} reputation, ` +
        `${ids.missing} missing ID(s) of ${ids.total}`
    );
    if (ids.missing > 0) {
      missingRequirementIds += ids.missing;
      missing.push(`${mode}: ${ids.missing} trader requirement(s) lack an upstream id`);
    }
  }

  if (missing.length > 0) {
    console.log(
      `${colors.yellow}WARNING: upstream trader requirements lack merge IDs${colors.reset}`
    );
    for (const line of missing) console.log(`  ${line}`);
  }
  console.log();
  return { missingRequirementIds };
}

/**
 * Report the mode-divergence registry against every recorded upstream mode.
 *
 * This is the check that catches a mirror-direction flip. `OVERRIDE_MISSING`
 * means consumers of that mode are being served a value we know is wrong.
 * `OVERRIDE_REDUNDANT` entries are deliberate guards and are reported for
 * visibility only - retiring them is what let the last regression through.
 */
function printDivergenceCoverage(registry: Record<string, TaskDivergence>): void {
  printHeader('MODE-DIVERGENCE COVERAGE');

  const missing: string[] = [];
  for (const [taskId, entry] of Object.entries(registry)) {
    if (entry.status === 'mode-exclusive') continue;
    for (const [field, definition] of Object.entries(entry.fields)) {
      for (const mode of SUPPORTED_GAME_MODES) {
        if (!(mode in definition)) {
          missing.push(
            `${entry.name} (${taskId}) ${field}: ${mode} truth not independently verified`
          );
        }
      }
    }
  }

  printCountSection(
    'Unverified mode values (capture/proof needed; not assumed from upstream)',
    'yellow',
    missing,
    icons.warning
  );
}

function printDivergenceReport(results: DivergenceResult[]): { actionable: number } {
  printHeader('MODE-DIVERGENCE REGISTRY');

  if (results.length === 0) {
    console.log(dim('  No divergences registered.'));
    console.log();
    return { actionable: 0 };
  }

  const grouped = categorizeDivergenceResults(results);
  const describe = (r: DivergenceResult): string =>
    `${r.taskName} (${r.taskId}) ${r.mode}.${r.field}: expected ${formatDivergenceValue(
      r.expected
    )}, upstream ${formatDivergenceValue(r.upstream)}${
      r.override === undefined ? '' : `, override ${formatDivergenceValue(r.override)}`
    }${r.confidence === 'high' ? '' : ` [${r.confidence} confidence]`}`;

  printCountSection(
    'Wrong data being served - no override corrects upstream (ADD an override)',
    'red',
    grouped.missing.map((r) => `${describe(r)}\n      proof: ${r.proof}`),
    icons.error
  );
  printCountSection(
    'Override present but disagrees with the recorded truth (FIX the override)',
    'red',
    grouped.wrong.map((r) => `${describe(r)}\n      proof: ${r.proof}`),
    icons.error
  );

  // Mirroring is the upstream root cause: identical values in both modes for a
  // field we know differs. Surface it so it can be reported upstream.
  const mirroredFields = new Map<string, DivergenceResult>();
  for (const r of grouped.mirrored) mirroredFields.set(`${r.taskId}:${r.field}`, r);
  printCountSection(
    'Upstream is MIRRORING one mode into the other (report to tarkov.dev)',
    'yellow',
    Array.from(mirroredFields.values()).map(
      (r) =>
        `${r.taskName} (${r.taskId}) ${r.field}: tarkov.dev serves the same value in both modes`
    ),
    icons.warning
  );

  printCountSection(
    'Overrides doing necessary work',
    'green',
    grouped.active.map(describe),
    icons.success
  );
  printCountSection(
    'Redundant guards - upstream currently correct, KEEP for flip protection',
    'cyan',
    grouped.redundant.map(describe),
    icons.info
  );
  printCountSection(
    'Upstream already correct, no override needed',
    'green',
    grouped.upstreamCorrect.map(
      (r) =>
        `${r.taskName} (${r.taskId}) ${r.mode}.${r.field} = ${formatDivergenceValue(r.upstream)}`
    ),
    icons.success
  );

  if (grouped.notInMode.length > 0) {
    printCountSection(
      'Registered field not applicable (task absent from that mode)',
      'cyan',
      grouped.notInMode.map((r) => `${r.taskName} (${r.taskId}) ${r.mode}.${r.field}`),
      icons.info
    );
  }

  return { actionable: grouped.missing.length + grouped.wrong.length };
}

function formatDivergenceValue(value: unknown): string {
  if (value === undefined) return 'absent';
  if (value === null) return 'null';
  return typeof value === 'string' ? `'${value}'` : String(value);
}

function isFieldAncestor(ancestor: string, field: string): boolean {
  return ['.', '[', ':'].some((separator) => field.startsWith(`${ancestor}${separator}`));
}

function isRetirableEntityField(
  detail: EntityValidationResult['details'][number],
  details: EntityValidationResult['details']
): boolean {
  if (detail.status !== 'fixed' || detail.field.includes('[')) return false;
  if (detail.field.startsWith('extractsAdd:')) return false;
  return !details.some(
    (parent) => parent.status === 'fixed' && isFieldAncestor(parent.field, detail.field)
  );
}

/** Report generic entity override/addition results. */
function printEntityResults(
  label: string,
  filePath: string,
  results: EntityValidationResult[]
): { errors: number; stale: number } {
  printHeader(`${label.toUpperCase()} OVERLAY CHECK`);
  console.log(dim(`  (${filePath})`));
  console.log();

  if (results.length === 0) {
    console.log(dim('  Nothing to verify (file empty or comment-only).'));
    console.log();
    return { errors: 0, stale: 0 };
  }

  const grouped = categorizeEntityResults(results);
  const lines = (list: EntityValidationResult[]) =>
    list.flatMap((r) => [r.id, ...r.details.map((d) => `   ${d.message}`)]);

  printCountSection(
    'Entries whose ID is missing upstream (verify the ID)',
    'red',
    grouped.removedFromApi.map((r) => r.id),
    icons.error
  );
  printCountSection(
    'Not redundant; correctness requires supporting evidence',
    'yellow',
    lines(grouped.stillNeeded),
    icons.warning,
    grouped.stillNeeded.length
  );
  printCountSection(
    'Fixed upstream - safe to retire',
    'green',
    lines(grouped.fixed),
    icons.success,
    grouped.fixed.length
  );

  // REMOVED_FROM_API results carry their own 'error' detail and are already
  // printed and counted via grouped.removedFromApi above, so exclude them here
  // to avoid double-reporting (and inflating the --strict actionable count).
  const identityErrors = results
    .filter((r) => r.status !== 'REMOVED_FROM_API')
    .flatMap((r) =>
      r.details.filter((d) => d.status === 'error').map((d) => `${r.id}: ${d.message}`)
    );
  if (identityErrors.length > 0) {
    printCountSection('Identity/consistency problems', 'red', identityErrors, icons.error);
  }

  const staleFieldsInNeededEntries = grouped.stillNeeded
    .filter((result) => result.adopted === undefined)
    .flatMap((result) =>
      result.details.filter((detail) => isRetirableEntityField(detail, result.details))
    ).length;

  return {
    errors: grouped.removedFromApi.length + identityErrors.length,
    stale:
      grouped.fixed.length +
      grouped.stillNeeded.filter((result) => result.adopted).length +
      staleFieldsInNeededEntries,
  };
}

/** Report story-chapter referential integrity problems. */
function printStoryChapterIssues(
  issues: StoryChapterIssue[],
  questRefsChecked: boolean
): { errors: number } {
  printHeader('STORY CHAPTER INTEGRITY');
  console.log(
    dim('  (overlay-authored; cannot be verified upstream, so references are checked instead)')
  );
  if (!questRefsChecked) {
    console.log(
      dim(
        '  (no data/reference/ reference available: quest-ID resolution skipped, internal consistency only)'
      )
    );
  }
  console.log();

  printCountSection(
    'Referential integrity problems',
    'red',
    issues.map((i) => `${i.chapterId} [${i.kind}]: ${i.message}`),
    icons.error
  );

  return { errors: issues.length };
}

/**
 * Parse each capture whose name matches `pattern`, yielding the raw document and
 * its unwrapped response envelope (captures use either decoded format).
 *
 * Reading lazily keeps per-file isolation for unreadable or unparsable captures:
 * one bad optional file is skipped without invalidating the definitions found in
 * the others. Note the isolation covers parsing only - a consumer that throws
 * while extracting abandons the remaining captures rather than skipping one, so
 * consumers guard their own field access.
 *
 * `pattern` must not carry the `g` or `y` flag: `test` is stateful with either,
 * which would silently skip alternating files.
 */
function* readReferenceCaptures(eftDir: string, files: string[], pattern: RegExp) {
  for (const file of files) {
    if (!pattern.test(file)) continue;
    try {
      const capture = resolveReferenceFile(file, eftDir);
      const raw = JSON.parse(readFileSync(capture, 'utf-8'));
      yield { raw, envelope: raw?.response?.body_response ?? raw?.response?.decoded_response };
    } catch {
      // Unusable optional captures do not invalidate definitions in other files.
    }
  }
}

/**
 * Quest definition IDs from every `quest_list` capture.
 *
 * Profile captures may contain only a subset of story sub-quests, so every
 * capture contributes. An ID merely mentioned by another quest is not a
 * definition, which is why only `_id` is read.
 */
function loadReferenceTaskIds(eftDir: string, files: string[]): string[] {
  const ids = new Set<string>();
  for (const { raw, envelope } of readReferenceCaptures(eftDir, files, /quest[_-]list.*\.json$/i)) {
    const quests = envelope?.data ?? raw?.data ?? raw;
    if (!Array.isArray(quests)) continue;
    for (const quest of quests) {
      const rawId = quest?._id;
      if (typeof rawId !== 'string') continue;
      const bare = rawId.match(/[0-9a-f]{24}/i)?.[0]?.toLowerCase();
      if (bare) ids.add(bare);
    }
  }
  return [...ids];
}

/**
 * Quest IDs from the local EFT reference, or null when no reference is present.
 *
 * Story-chapter quests are absent from tarkov.dev, so this is the only source
 * that can resolve them. Two reference payloads are needed:
 *
 * - `quest_list` carries ordinary trader quests, which is what story-chapter
 *   objectives point at via `sourceQuestId`.
 * - `quest_getMainQuestsList` carries the story chapters themselves, which is
 *   what `chapterQuestId` points at. Chapter IDs are NOT in `quest_list`, so
 *   without this file every chapter would look unresolvable.
 *
 * This checks provenance, not current unlock values.
 */
export function loadReferenceQuestIds(eftDir?: string): Set<string> | null {
  let files: string[];
  try {
    eftDir ??= resolveReferenceDirectory(referenceDirectory(rootDir), rootDir);
    if (!existsSync(eftDir)) return null;
    files = readdirSync(eftDir, { recursive: true }).map(String);
  } catch {
    return null; // Optional references may be unreadable or disappear during a run.
  }

  // Profile captures may contain only a subset of story sub-quests, so
  // definitions are collected from every capture. An ID merely mentioned by
  // another quest is not a definition.
  const ids = new Set(loadReferenceTaskIds(eftDir, files));

  // Chapter IDs alone cannot adjudicate whether sub-quest IDs are missing.
  if (ids.size === 0) return null;

  for (const chapterId of loadReferenceChapterIds(eftDir, files)) ids.add(chapterId);

  return ids;
}

/** Story chapter IDs from a `quest_getMainQuestsList` capture, if present. */
function loadReferenceChapterIds(eftDir: string, files: string[]): string[] {
  const ids = new Set<string>();
  for (const { raw, envelope } of readReferenceCaptures(
    eftDir,
    files,
    /getmainquestslist.*\.json$/i
  )) {
    const decoded = envelope ?? raw;
    const data = decoded?.data ?? decoded;
    if (!Array.isArray(data?.chapters)) continue;
    for (const chapter of data.chapters) {
      if (typeof chapter?.ChapterId === 'string') ids.add(chapter.ChapterId);
    }
  }
  return [...ids];
}

/** Report suppressions that no longer suppress anything. */
function printSuppressionResults(results: SuppressionStaleness[]): { stale: number } {
  printHeader('SUPPRESSION STALENESS');

  const stale = results.filter((r) => r.stale);
  const live = results.filter((r) => !r.stale);

  printCountSection(
    'Stale suppressions - upstream quirk is gone, remove these',
    'yellow',
    stale.map((r) => `${r.taskId}${r.objectiveId ? ` / ${r.objectiveId}` : ''}: ${r.message}`),
    icons.warning
  );
  printCountSection(
    'Suppressions still relevant',
    'green',
    live.map((r) => `${r.taskId}${r.objectiveId ? ` / ${r.objectiveId}` : ''}: ${r.message}`),
    icons.success
  );

  return { stale: stale.length };
}

/**
 * Fetch tasks once per game mode. The base pass and the mode loop both need
 * regular-mode data; without memoization the (large) regular-mode payloads
 * would be downloaded twice in a single run.
 */
function createTaskFetcher(): (mode?: GameMode) => Promise<TaskDataWithRequirementCounts> {
  const cache = new Map<GameMode, Promise<TaskDataWithRequirementCounts>>();
  return (mode: GameMode = 'regular') => {
    let tasks = cache.get(mode);
    if (!tasks) {
      tasks = fetchTasksWithRequirementCounts(mode).catch((error) => {
        cache.delete(mode);
        throw error;
      });
      cache.set(mode, tasks);
    }
    return tasks;
  };
}

type GateCounts = Pick<ValidationGateCounts, 'actionable' | 'staleProblems' | 'upstreamProblems'>;
type TasksByMode = Partial<Record<GameMode, TaskData[]>>;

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
  itemIdsByMode?: Partial<Record<GameMode, ReadonlySet<string>>>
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
          ? fetchItemValidationSnapshot(mode).then(({ items, data }) => {
              if (itemIdsByMode) {
                const records = comparisonRecords(data.items, `${mode}/items`);
                itemIdsByMode[mode] = new Set(records.map(({ id }) => id as string));
              }
              return items;
            })
          : fetchRawEntities(mode, spec.endpoint, spec.collectionKey);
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

function knownStoryQuestIds(
  apiTasksByMode: TasksByMode,
  additions: Record<string, TaskAddition>
): Set<string> | undefined {
  const reference = loadReferenceQuestIds();
  if (!reference) return undefined;
  const ids = new Set(reference);
  for (const mode of SUPPORTED_GAME_MODES) {
    for (const task of apiTasksByMode[mode] ?? []) ids.add(task.id);
    addAdditionIds(ids, loadModeTaskAdditions(mode));
  }
  addAdditionIds(ids, additions);
  return ids;
}

function checkStoryData(
  apiTasksByMode: TasksByMode,
  additions: Record<string, TaskAddition>
): GateCounts {
  const storyChapters = loadOptional('additions', 'storyChapters.json5');
  if (Object.keys(storyChapters).length === 0)
    return { actionable: 0, staleProblems: 0, upstreamProblems: 0 };
  // Story quests are absent upstream: without the local reference only internal consistency is checkable.
  const known = knownStoryQuestIds(apiTasksByMode, additions);
  const { errors } = printStoryChapterIssues(
    checkStoryChapterIntegrity(storyChapters, known),
    known !== undefined
  );
  return { actionable: errors, staleProblems: 0, upstreamProblems: 0 };
}

function checkSuppressions(apiTasks: TaskData[], apiTasksByMode: TasksByMode): GateCounts {
  let actionable = 0;
  // Suppressions hide real upstream quirks; a dead one hides future problems.
  const suppressions = loadOptional('suppressions', 'tasks.json5');
  if (Object.keys(suppressions).length > 0) {
    // A suppression may target a mode-exclusive task (e.g. a PvE-only quest),
    // so resolve IDs against every mode rather than regular alone - otherwise
    // a live suppression would be reported as stale.
    const allModeTasks = new Map<string, TaskData>();
    for (const task of apiTasks) allModeTasks.set(task.id, task);
    for (const mode of SUPPORTED_GAME_MODES) {
      for (const task of apiTasksByMode[mode] ?? []) allModeTasks.set(task.id, task);
    }
    // A stale suppression is a dead overlay entry (overlay inconsistency), so
    // it counts toward the --strict gate alongside the other checks.
    actionable += printSuppressionResults(
      checkTaskSuppressionStaleness(suppressions, [...allModeTasks.values()])
    ).stale;
  }

  return { actionable, staleProblems: 0, upstreamProblems: 0 };
}

function applySharedTask(task: TaskData, patch: TaskOverride = {}): ComparisonTaskData {
  const source = comparisonTask(task);
  const { objectives, objectivesAdd, objectivesRemove, ...fields } = patch;
  const result = { ...source, ...fields };
  if (!validObjectiveCollection(source.objectives)) return result;
  const removed = new Set(objectivesRemove ?? []);
  const patched = source
    .objectives!.filter((objective) => !removed.has(objective.id))
    .map((objective) => ({
      ...objective,
      ...objectives?.[objective.id],
    }));
  result.objectives = [...patched, ...(objectivesAdd ?? [])] as ComparisonTaskData['objectives'];
  return result;
}

/** Mode removals must preserve the effective shared correction beneath them. */
export function validateModeTaskOverrides(
  overrides: Record<string, TaskOverride>,
  shared: Record<string, TaskOverride>,
  tasks: TaskData[]
): ValidationResult[] {
  const inherited = tasks.map((task) => applySharedTask(task, shared[task.id]));
  return validateAllOverrides(overrides, inherited).map((result) => {
    // Conflicts that only appear once the shared layer is applied (a shared
    // patch or addition of an objective this mode removes).
    const ownConflicts = new Set(
      objectiveRemovalConflicts(overrides[result.id] ?? {}).map((detail) => detail.field)
    );
    const layeredConflicts = shared[result.id]
      ? objectiveRemovalConflicts(
          mergeTaskOverride(shared[result.id], overrides[result.id])
        ).filter((detail) => !ownConflicts.has(detail.field))
      : [];
    const details = [...result.details, ...layeredConflicts];
    const stillNeeded = result.stillNeeded || layeredConflicts.length > 0;
    return {
      ...result,
      stillNeeded,
      status: stillNeeded && result.status === 'FIXED' ? 'NEEDED' : result.status,
      details: details.map((detail) => ({
        ...detail,
        message: `Shared-applied baseline: ${detail.message}`,
      })),
      comparison: result.comparison?.map((row) => ({
        ...row,
        reason: `${row.reason}; shared overlay is applied before this mode correction`,
      })),
    };
  });
}

type TaskCorrectionUnit = { field: string; patch: TaskOverride };

function objectiveCorrectionUnits(
  objectives: NonNullable<TaskOverride['objectives']>
): TaskCorrectionUnit[] {
  return Object.entries(objectives).flatMap(([id, patch]) =>
    Object.entries(patch).map(([field, value]) => ({
      field: `objective:${id}:${field}`,
      patch: { objectives: { [id]: { [field]: value } } } as TaskOverride,
    }))
  );
}

function taskCorrectionUnits(patch: TaskOverride): TaskCorrectionUnit[] {
  const { objectives, objectivesRemove, ...fields } = patch;
  const units = Object.entries(fields).map(([field, value]) => ({
    field,
    patch: { [field]: value } as TaskOverride,
  }));
  // One unit per removed ID, so a live removal cannot hide one that is already
  // redundant in every mode.
  const removals = (objectivesRemove ?? []).map((id) => ({
    field: `objectivesRemove:${id}`,
    patch: { objectivesRemove: [id] } as TaskOverride,
  }));
  return [...units, ...objectiveCorrectionUnits(objectives ?? {}), ...removals];
}

function coversCorrection(shared: unknown, mode: unknown): boolean {
  if (!isCorrectionRecord(shared)) return mode !== undefined;
  if (!isCorrectionRecord(mode)) return false;
  return Object.entries(shared).every(
    ([key, value]) => Object.hasOwn(mode, key) && coversCorrection(value, mode[key])
  );
}

function isCorrectionRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchingModeUnit(
  unit: TaskCorrectionUnit,
  modePatch: TaskOverride = {}
): TaskCorrectionUnit | undefined {
  // Additions concatenate and removals union across layers, so a mode entry
  // never masks the shared one.
  if (unit.field === 'objectivesAdd' || unit.field.startsWith('objectivesRemove')) return undefined;
  return taskCorrectionUnits(modePatch).find((candidate) => candidate.field === unit.field);
}

function correctionMasked(
  id: string,
  unit: TaskCorrectionUnit,
  modePatch: TaskOverride | undefined,
  tasks: TaskData[]
): boolean {
  const modeUnit = matchingModeUnit(unit, modePatch);
  if (!modeUnit || !coversCorrection(unit.patch, modeUnit.patch)) return false;
  return independentlyNeededModeUnit(id, unit, modeUnit, tasks);
}

function independentlyNeededModeUnit(
  id: string,
  shared: TaskCorrectionUnit,
  mode: TaskCorrectionUnit,
  tasks: TaskData[]
): boolean {
  const task = tasks.find((candidate) => candidate.id === id);
  if (!task) return false;
  const baseline = applySharedTask(task, shared.patch);
  const result = validateAllOverrides({ [id]: mode.patch }, [baseline])[0];
  return (
    result.details.every((detail) => ['fixed', 'needed'].includes(detail.status)) &&
    result.details.some((detail) => detail.status === 'needed')
  );
}

function availableModeTasks(tasksByMode: TasksByMode, mode: GameMode): TaskData[] {
  return tasksByMode[mode] ?? [];
}

function unitModeResult(
  id: string,
  unit: TaskCorrectionUnit,
  mode: GameMode,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>>
): ValidationResult {
  const result = validateAllOverrides(
    { [id]: unit.patch },
    availableModeTasks(tasksByMode, mode)
  )[0];
  if (correctionMasked(id, unit, patchesByMode[mode]?.[id], availableModeTasks(tasksByMode, mode)))
    return { ...result, status: 'FIXED', stillNeeded: false, details: [] };
  if (result.status !== 'REMOVED_FROM_API') return result;
  return {
    ...result,
    status: 'NEEDED',
    stillNeeded: true,
    details: [
      {
        field: unit.field,
        status: 'check',
        message: 'Task unavailable in this mode; retirement is unverified',
      },
    ],
  };
}

function sharedUnitDetail(
  id: string,
  unit: TaskCorrectionUnit,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>>
): ValidationDetail {
  const needed = SUPPORTED_GAME_MODES.filter(
    (mode) => unitModeResult(id, unit, mode, tasksByMode, patchesByMode).stillNeeded
  );
  return {
    field: unit.field,
    status: needed.length ? 'needed' : 'fixed',
    message: needed.length
      ? `${unit.field}: keep shared correction; required or unverified in ${needed.join(', ')}`
      : `${unit.field}: redundant after shared/mode layering in every supported mode`,
  };
}

function sharedModeComparison(
  id: string,
  patch: TaskOverride,
  mode: GameMode,
  tasksByMode: TasksByMode
): OverlayComparisonDetail[] {
  const result = validateAllOverrides({ [id]: patch }, tasksByMode[mode] ?? [])[0];
  return (result.comparison ?? []).map((row) => ({
    ...row,
    field: `${mode}.${row.field}`,
    reason: `${row.reason}; raw upstream comparison, retirement also accounts for mode masking`,
  }));
}

function absentFromLoadedMode(id: string, tasks: TaskData[] | undefined): boolean {
  if (!tasks) return false;
  return !tasks.some((task) => task.id === id);
}

function absentFromEveryMode(id: string, tasksByMode: TasksByMode): boolean {
  return SUPPORTED_GAME_MODES.every((mode) => absentFromLoadedMode(id, tasksByMode[mode]));
}

function removedSharedTask(id: string): ValidationResult {
  return {
    id,
    name: id,
    status: 'REMOVED_FROM_API',
    stillNeeded: false,
    details: [
      {
        field: 'task',
        status: 'info',
        message: 'Task absent from every loaded supported mode; remove the shared override',
      },
    ],
  };
}

/** Shared retirement is authoritative only after examining every supported mode. */
export function validateSharedTaskOverrides(
  shared: Record<string, TaskOverride>,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>> = {}
): ValidationResult[] {
  return Object.entries(shared).map(([id, patch]) => {
    if (absentFromEveryMode(id, tasksByMode)) return removedSharedTask(id);
    const details = [
      ...taskCorrectionUnits(patch).map((unit) =>
        sharedUnitDetail(id, unit, tasksByMode, patchesByMode)
      ),
      // Units are judged one at a time, so check the whole patch for removals
      // that contradict its own patches or additions.
      ...objectiveRemovalConflicts(patch),
    ];
    const stillNeeded = details.some((detail) => detail.status !== 'fixed');
    const name =
      Object.values(tasksByMode)
        .flat()
        .find((task) => task.id === id)?.name ?? id;
    return {
      id,
      name,
      details,
      stillNeeded,
      status: stillNeeded ? 'NEEDED' : 'FIXED',
      comparison: SUPPORTED_GAME_MODES.flatMap((mode) =>
        sharedModeComparison(id, patch, mode, tasksByMode)
      ),
    };
  });
}

export function checkSharedTaskOverrides(
  shared: Record<string, TaskOverride>,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>> = {}
): number {
  const report = printResults(validateSharedTaskOverrides(shared, tasksByMode, patchesByMode));
  return report.obsoleteEntries + report.staleFields;
}

export function checkModeOverrides(
  mode: GameMode,
  overrides: Record<string, TaskOverride>,
  tasks: TaskData[],
  shared: Record<string, TaskOverride>
): number {
  if (Object.keys(overrides).length === 0) return 0;
  printProgress(`Validating ${mode} mode overrides...\n`);
  const report = printResults(validateModeTaskOverrides(overrides, shared, tasks), {
    titlePrefix: mode.toUpperCase(),
    overridePath: `src/overrides/modes/${mode}/tasks.json5`,
  });
  return report.obsoleteEntries + report.staleFields;
}

function checkModeAdditions(
  mode: GameMode,
  additions: Record<string, TaskAddition>,
  tasks: TaskData[]
): number {
  if (Object.keys(additions).length === 0) return 0;
  printProgress(`Checking ${mode} mode additions against API...\n`);
  return printAdditionResults(checkTaskAdditions(additions, tasks), mode.toUpperCase()).resolved;
}

function resolvedAdditionKeys(results: AdditionResult[], keys: Set<string>): void {
  for (const result of results)
    if (result.adopted || result.status === 'RESOLVED') keys.add(result.key);
}

function checkSharedModeAdditions(
  mode: GameMode,
  additions: Record<string, TaskAddition>,
  tasks: TaskData[],
  keys: Set<string>
): void {
  if (mode === 'regular') return;
  const results = checkTaskAdditions(additions, tasks);
  resolvedAdditionKeys(results, keys);
  printAdditionResults(results, `SHARED ADDITIONS VS ${mode.toUpperCase()}`);
}

async function checkModeTasks(
  getTasksForMode: ReturnType<typeof createTaskFetcher>,
  overrides: Record<string, TaskOverride>,
  additions: Record<string, TaskAddition>,
  resolvedSharedKeys: Set<string>,
  crossCheckGroups: Array<{ label: string; overrides: Record<string, TaskOverride> }>
) {
  let staleProblems = 0;
  let upstreamProblems = 0;
  // Per-mode API data and overrides, reused by the divergence and
  // cross-mode passes so nothing is fetched twice.
  const modeOverridesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>> = {};
  const apiTasksByMode: Partial<Record<GameMode, TaskData[]>> = {};
  const sourceTaskDataByMode: Partial<Record<GameMode, Record<string, unknown>>> = {};
  // Keyed snapshots keep each mode's tasks and its raw trader-requirement ID
  // counts together, so the diagnostic cannot see one without the other.
  const snapshotsByMode: Partial<Record<GameMode, TaskDataWithRequirementCounts>> = {};

  // Validate mode-specific overrides and additions
  for (const mode of SUPPORTED_GAME_MODES) {
    const modeOverrides = loadModeTaskOverrides(mode);
    const modeAdditions = loadModeTaskAdditions(mode);
    modeOverridesByMode[mode] = modeOverrides;

    printProgress(`Fetching ${mode} tasks from tarkov.dev API...`);
    const modeSnapshot = await getTasksForMode(mode);
    const modeApiTasks = modeSnapshot.tasks;
    apiTasksByMode[mode] = modeApiTasks;
    sourceTaskDataByMode[mode] = modeSnapshot.sourceData;
    snapshotsByMode[mode] = modeSnapshot;
    printSuccess(`Fetched ${modeApiTasks.length} ${mode} tasks from API\n`);

    const modeOverrideCount = Object.keys(modeOverrides).length;

    if (modeOverrideCount > 0) crossCheckGroups.push({ label: mode, overrides: modeOverrides });
    staleProblems += checkModeOverrides(mode, modeOverrides, modeApiTasks, overrides);
    staleProblems += checkModeAdditions(mode, modeAdditions, modeApiTasks);
    checkSharedModeAdditions(mode, additions, modeApiTasks, resolvedSharedKeys);
  }
  staleProblems += resolvedSharedKeys.size;

  // The mode loop covers `regular` too, so every supported mode's raw
  // diagnostic is already recorded here.
  upstreamProblems += printRequirementTypeCounts(snapshotsByMode).missingRequirementIds;

  staleProblems += checkSharedTaskOverrides(overrides, apiTasksByMode, modeOverridesByMode);

  return {
    apiTasksByMode,
    sourceTaskDataByMode,
    modeOverridesByMode,
    staleProblems,
    upstreamProblems,
  };
}

function checkModeDivergences(
  overrides: Record<string, TaskOverride>,
  tasksByMode: TasksByMode,
  overridesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>>
): number {
  const divergences = loadDivergences();
  printDivergenceCoverage(divergences);
  const modes = Object.fromEntries(
    SUPPORTED_GAME_MODES.map((mode) => [
      mode,
      tasksByMode[mode]
        ? { apiTasks: tasksByMode[mode], modeOverrides: overridesByMode[mode] ?? {} }
        : undefined,
    ])
  );
  return printDivergenceReport(validateDivergences(divergences, overrides, modes)).actionable;
}

function printGateProblems({
  strict,
  failOnStale,
  failOnUpstream,
  actionable,
  staleProblems,
  upstreamProblems,
}: ValidationGateCounts): void {
  // Printed whenever the count is non-zero, gate or no gate: the whole point
  // of issue #276 is that this must not pass silently. Only the exit code is
  // opt-in.
  if (upstreamProblems > 0) {
    printError(
      `\n${upstreamProblems} upstream data-quality problem(s) found : ${icons.error}. ` +
        'Trader requirements arrived without a merge id, so the adapter synthesizes ' +
        'an overlay.* id for them - the same shape our own additions use. An overlay ' +
        'addition can therefore collide with a real upstream requirement instead of ' +
        'being added alongside it. Nothing here can fix it; report it upstream.' +
        (failOnUpstream ? '' : ' (not gated; pass --fail-on-upstream to fail on this)')
    );
  }

  if (actionable > 0 && strict) {
    printError(
      `\n${actionable} actionable problem(s) found (--strict) : ${icons.error}. ` +
        'Data is being served incorrectly or the overlay is inconsistent.'
    );
  }

  if (staleProblems > 0 && failOnStale) {
    printError(
      `\n${staleProblems} stale overlay field/entry problem(s) found (--fail-on-stale) : ${icons.error}. ` +
        'Remove data now supplied upstream or scope it to the modes where it is still missing.'
    );
  }
}

/**
 * Main validation function
 */
async function main(): Promise<void> {
  const strict = process.argv.includes('--strict');
  const failOnStale = process.argv.includes('--fail-on-stale');
  const failOnUpstream = process.argv.includes('--fail-on-upstream');
  const getTasksForMode = createTaskFetcher();
  /** Problems that mean data is being served wrong or the overlay is inconsistent. */
  let actionable = 0;
  /** Overlay entries or fields now supplied upstream and safe to remove. */
  let staleProblems = 0;
  /**
   * Upstream data-quality regressions, currently trader requirements arriving
   * without a merge identity (issue #276). Deliberately kept out of
   * `actionable` and `staleProblems`: it is neither an overlay inconsistency nor
   * a stale overlay field, and it gets its own exit code so automation can tell
   * "our overlay is out of date" from "upstream regressed".
   *
   * Always reported; gated only under the opt-in `--fail-on-upstream`. Nobody
   * working in this repo can fix an upstream data problem, so wiring it into the
   * CI gate would block every PR for the duration of someone else's outage.
   */
  let upstreamProblems = 0;

  try {
    assertComparisonCoverage(srcDir);
    printProgress('Loading task overrides...');
    const overrides = loadTaskOverrides();
    const taskCount = Object.keys(overrides).length;
    printSuccess(`Found ${taskCount} task override(s)\n`);

    printProgress('Loading task additions and editions...');
    const additions = loadTaskAdditions();
    const editions = loadEditions();
    const additionsCount = Object.keys(additions).length;
    const editionsCount = Object.keys(editions).length;
    printSuccess(`Found ${additionsCount} task addition(s) and ${editionsCount} edition(s)\n`);

    printProgress('Fetching current data from tarkov.dev API...');
    const { tasks: apiTasks } = await getTasksForMode();
    printSuccess(`Fetched ${apiTasks.length} tasks from API\n`);

    // Collect every override group for the reference cross-check below.
    const crossCheckGroups: Array<{ label: string; overrides: Record<string, TaskOverride> }> = [
      { label: 'base', overrides },
    ];

    printProgress('Checking additions against API...\n');
    const staleSharedAdditionKeys = new Set<string>();
    const regularAdditionResults = checkTaskAdditions(additions, apiTasks);
    resolvedAdditionKeys(regularAdditionResults, staleSharedAdditionKeys);
    printAdditionResults(regularAdditionResults);

    const modeCounts = await checkModeTasks(
      getTasksForMode,
      overrides,
      additions,
      staleSharedAdditionKeys,
      crossCheckGroups
    );
    const { apiTasksByMode, sourceTaskDataByMode, modeOverridesByMode } = modeCounts;
    staleProblems += modeCounts.staleProblems;
    upstreamProblems += modeCounts.upstreamProblems;

    printProgress('Checking edition exclusions against API...\n');
    const missingEditionRefs = checkEditionTaskReferences(editions, apiTasks);
    printEditionReferenceResults(missingEditionRefs);

    actionable += checkModeDivergences(overrides, apiTasksByMode, modeOverridesByMode);

    const contractCounts = await checkAdditionContracts(srcDir, apiTasksByMode);
    const itemIdsByMode: Partial<Record<GameMode, ReadonlySet<string>>> = {};
    const entityCounts = await checkEntityData(srcDir, itemIdsByMode);
    const mapCounts = await checkMapData();
    const supplementCounts = {
      ...(await checkSupplements(srcDir, undefined, sourceTaskDataByMode, itemIdsByMode)),
      upstreamProblems: 0,
    };
    const storyCounts = checkStoryData(apiTasksByMode, additions);
    const suppressionCounts = checkSuppressions(apiTasks, apiTasksByMode);
    for (const counts of [
      contractCounts,
      entityCounts,
      mapCounts,
      supplementCounts,
      storyCounts,
      suppressionCounts,
    ]) {
      actionable += counts.actionable;
      staleProblems += counts.staleProblems;
      upstreamProblems += counts.upstreamProblems;
    }

    actionable += printReferenceCrossCheck(crossCheckGroups);

    printProgress('Checking locale overrides against tarkov.dev bundles...\n');
    staleProblems += await checkLocaleOverrides();

    // Every problem that has a count gets its summary printed, so enabling one
    // gate never hides another's findings in a multi-thousand-line log. Only the
    // exit code is exclusive, and the most specific classification wins: an
    // upstream regression (4) is neither an overlay inconsistency (2) nor a
    // stale overlay field (3).
    const exitCode = getValidationExitCode({
      strict,
      failOnStale,
      failOnUpstream,
      actionable,
      staleProblems,
      upstreamProblems,
    });

    printGateProblems({
      strict,
      failOnStale,
      failOnUpstream,
      actionable,
      staleProblems,
      upstreamProblems,
    });

    process.exit(exitCode);
  } catch (error) {
    printError('Error during validation:', error as Error);
    process.exit(1);
  }
}

if (isDirectExecution(import.meta.url)) {
  main();
}
