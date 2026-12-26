import {
  type TaskOverride,
  type GameMode,
  dim,
  printHeader,
  colors,
  formatCountLabel,
  icons,
} from '../../src/lib/index.js';
import { resolveReferenceDirectory, referenceDirectory } from '../local-reference.js';
import { rootDir } from './loaders.js';
import { loadEftTasks, detectReferenceMode } from '../lib/eft-reference.js';
import { type CrossCheckEntry, crossCheckOverrides } from '../lib/eft-comparison.js';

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
