import {
  type ValidationResult,
  icons,
  type ValidationDetail,
  colors,
  printHeader,
  bold,
  dim,
  categorizeResults,
  printCountSection,
  formatCountLabel,
  type GameMode,
  type TaskDataWithRequirementCounts,
  SUPPORTED_GAME_MODES,
} from '../../src/lib/index.js';
import {
  type AdditionStatus,
  type AdditionResult,
  type EditionTaskReference,
} from './task-additions.js';
import { printInformationalSection, summaryOnly } from './summary.js';
import { countRequirementTypes } from './gates.js';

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

/**
 * Print validation results for all tasks
 */
type ResultPrintOptions = {
  titlePrefix?: string;
  overridePath?: string;
};

function printTaskDetails(result: ValidationResult): void {
  const summary = summaryOnly();
  const rows = visibleComparisons(result.comparison);
  const details = summary
    ? result.details.filter(
        (detail) => detail.status === 'check' && !/unverified/i.test(detail.message)
      )
    : result.details;
  if (summary && !rows.length && !details.length && result.status !== 'NOT_FOUND') return;
  const icon = STATUS_ICONS[result.status];
  console.log(`${bold(result.name)} ${dim(`(${result.id})`)} : ${icon}`);
  for (const row of rows) {
    console.log(`   ${row.field}: ${row.status.toUpperCase()} - ${row.reason}`);
  }
  for (const detail of details) {
    const color = DETAIL_COLORS[detail.status];
    console.log(`   ${color}${detail.message}${colors.reset}`);
  }
  console.log();
}

function visibleComparisons(rows: ValidationResult['comparison'] = []) {
  return summaryOnly() ? rows.filter((row) => row.status === 'invalid') : rows;
}

export function printResults(
  results: ValidationResult[],
  options: ResultPrintOptions = {}
): { obsoleteEntries: number; staleFields: number } {
  const title = options.titlePrefix
    ? `${options.titlePrefix} OVERLAY VALIDATION REPORT`
    : 'OVERLAY VALIDATION REPORT';
  const overridePath = options.overridePath ?? 'src/overrides/tasks.json5';

  printHeader(title);

  results.forEach(printTaskDetails);

  // Print summary
  printHeader(options.titlePrefix ? `${options.titlePrefix} SUMMARY` : 'SUMMARY');

  const { stillNeeded, fixed, removedFromApi } = categorizeResults(results);
  const line = (r: ValidationResult) => `${r.name} (${r.id})`;

  printInformationalSection(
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

export function printAdditionResults(
  results: AdditionResult[],
  titlePrefix?: string
): { resolved: number } {
  const checkTitle = titlePrefix ? `${titlePrefix} ADDITIONS CHECK` : 'ADDITIONS CHECK';
  const summaryTitle = titlePrefix ? `${titlePrefix} ADDITIONS SUMMARY` : 'ADDITIONS SUMMARY';

  printHeader(checkTitle);

  for (const result of results) {
    const rows = visibleComparisons(result.comparison);
    if (summaryOnly() && result.status === 'MISSING' && !result.adopted && !rows.length) continue;
    const icon = ADDITION_ICONS[result.status];
    const color = ADDITION_COLORS[result.status];
    console.log(`${bold(result.name)} ${dim(`(${result.key})`)} : ${icon}`);
    console.log(`   ${color}${result.message}${colors.reset}`);
    for (const detail of rows) {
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
  printInformationalSection('Still missing from API', 'yellow', byStatus('MISSING'), icons.warning);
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

export function printEditionReferenceResults(missing: EditionTaskReference[]): void {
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
export function printRequirementTypeCounts(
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
