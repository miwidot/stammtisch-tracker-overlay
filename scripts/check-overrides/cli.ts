import {
  type GameMode,
  type TaskDataWithRequirementCounts,
  fetchTasksWithRequirementCounts,
  type TaskAddition,
  type TaskData,
  printProgress,
  type TaskOverride,
  SUPPORTED_GAME_MODES,
  printSuccess,
  validateDivergences,
  printError,
  icons,
  createEndpointCache,
  fetchMapValidationData,
  fetchTarkovEnvelope,
} from '../../src/lib/index.js';
import {
  printAdditionResults,
  printRequirementTypeCounts,
  printEditionReferenceResults,
} from './render.js';
import {
  checkTaskAdditions,
  type AdditionResult,
  checkEditionTaskReferences,
} from './task-additions.js';
import {
  loadModeTaskOverrides,
  loadModeTaskAdditions,
  loadDivergences,
  srcDir,
  loadTaskOverrides,
  loadTaskAdditions,
  loadEditions,
} from './loaders.js';
import { checkModeOverrides, checkSharedTaskOverrides } from './task-retirement.js';
import { type TasksByMode, type ValidationGateCounts, getValidationExitCode } from './gates.js';
import { printDivergenceCoverage, printDivergenceReport } from './divergences.js';
import { assertComparisonCoverage } from '../../src/lib/comparison-coverage.js';
import { checkAdditionContracts, fetchContractContext } from '../check-addition-contracts.js';
import { checkEntityData, checkMapData, checkStoryData, checkSuppressions } from './entities.js';
import { checkSupplements } from '../check-supplements.js';
import { printReferenceCrossCheck } from './reference.js';
import { prefetchLocaleOverrides } from './locales.js';
import { prefetch } from './prefetch.js';
import { reportSection } from './summary.js';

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
  getTasksForMode: (mode: GameMode) => Promise<TaskDataWithRequirementCounts>,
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
 * --summary keeps section totals, review findings and gate diagnostics while
 * omitting routine field comparisons. It never changes which checks run.
 */
export async function main(): Promise<void> {
  const strict = process.argv.includes('--strict');
  const failOnStale = process.argv.includes('--fail-on-stale');
  const failOnUpstream = process.argv.includes('--fail-on-upstream');
  const cache = createEndpointCache();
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
    // Reuse the regular snapshot for the base pass. Each mode can start its
    // contract requests as soon as its own task snapshot is ready.
    const getTasksForMode = prefetch(SUPPORTED_GAME_MODES, (mode) =>
      fetchTasksWithRequirementCounts(mode, cache)
    );
    const getContext = prefetch(SUPPORTED_GAME_MODES, async (mode) =>
      fetchContractContext(mode, (await getTasksForMode(mode)).tasks, cache)
    );
    const { tasks: apiTasks } = await getTasksForMode('regular');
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
    const missingEditionRefs = checkEditionTaskReferences(editions, apiTasksByMode);
    printEditionReferenceResults(missingEditionRefs);

    actionable += checkModeDivergences(overrides, apiTasksByMode, modeOverridesByMode);

    // Entity and map checks reuse the warmed endpoints. Supplements also
    // need the item IDs collected by checkEntityData, so keep reports serial.
    const checkLocaleOverrides = prefetchLocaleOverrides(cache);
    const contractCounts = await reportSection('Addition contracts', () =>
      checkAdditionContracts(srcDir, apiTasksByMode, getContext, undefined, cache)
    );
    const itemIdsByMode: Partial<Record<GameMode, ReadonlySet<string>>> = {};
    const entityCounts = await checkEntityData(srcDir, itemIdsByMode, cache);
    const mapCounts = await checkMapData(srcDir, (mode) => fetchMapValidationData(mode, cache));
    const supplementCounts = {
      ...(await reportSection('Supplements', () =>
        checkSupplements(
          srcDir,
          (path, retry) => fetchTarkovEnvelope(path, retry, cache),
          sourceTaskDataByMode,
          itemIdsByMode
        )
      )),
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
