import {
  type EntityValidationResult,
  printHeader,
  dim,
  categorizeEntityResults,
  printCountSection,
  icons,
  type StoryChapterIssue,
  type SuppressionStaleness,
} from '../../src/lib/index.js';
import { printInformationalSection, summaryOnly } from './summary.js';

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
export function printEntityResults(
  label: string,
  filePath: string,
  results: EntityValidationResult[]
): { errors: number; stale: number } {
  printHeader(`${label.toUpperCase()} OVERLAY CHECK`);
  console.log(dim(`  (${filePath})`));
  console.log();

  if (results.length === 0) {
    console.log(dim('  Nothing to verify (no entries).'));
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
  printInformationalSection(
    'Not redundant; correctness requires supporting evidence',
    'yellow',
    summaryOnly() ? [] : lines(grouped.stillNeeded),
    icons.warning,
    grouped.stillNeeded.length
  );
  printCountSection(
    'Fixed upstream - safe to retire',
    'green',
    summaryOnly() ? grouped.fixed.map((r) => r.id) : lines(grouped.fixed),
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

  const adopted = grouped.stillNeeded.filter((result) => result.adopted);
  const staleFields = grouped.stillNeeded
    .filter((result) => result.adopted === undefined)
    .flatMap((result) =>
      result.details
        .filter((detail) => isRetirableEntityField(detail, result.details))
        .map((detail) => `${result.id} ${detail.field}: ${detail.message}`)
    );
  if (summaryOnly()) {
    if (adopted.length)
      printCountSection(
        'Duplicate additions upstream (review)',
        'yellow',
        adopted.map((r) => r.id),
        icons.warning
      );
    if (staleFields.length)
      printCountSection('Individual fields fixed upstream', 'yellow', staleFields, icons.sync);
  }

  return {
    errors: grouped.removedFromApi.length + identityErrors.length,
    stale: grouped.fixed.length + adopted.length + staleFields.length,
  };
}

/** Report story-chapter referential integrity problems. */
export function printStoryChapterIssues(
  issues: StoryChapterIssue[],
  questRefsChecked: 'none' | 'partial' | 'full'
): { errors: number } {
  printHeader('STORY CHAPTER INTEGRITY');
  console.log(
    dim('  (overlay-authored; cannot be verified upstream, so references are checked instead)')
  );
  if (questRefsChecked === 'partial') {
    console.log(
      dim(
        '  (partial reference: source quest IDs checked, chapter quest IDs skipped without a chapter capture)'
      )
    );
  }
  if (questRefsChecked === 'none') {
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

/** Report suppressions that no longer suppress anything. */
export function printSuppressionResults(results: SuppressionStaleness[]): { stale: number } {
  printHeader('SUPPRESSION STALENESS');

  const stale = results.filter((r) => r.stale);
  const live = results.filter((r) => !r.stale);

  printCountSection(
    'Stale suppressions - upstream quirk is gone, remove these',
    'yellow',
    stale.map((r) => `${r.taskId}${r.objectiveId ? ` / ${r.objectiveId}` : ''}: ${r.message}`),
    icons.warning
  );
  printInformationalSection(
    'Suppressions still relevant',
    'green',
    live.map((r) => `${r.taskId}${r.objectiveId ? ` / ${r.objectiveId}` : ''}: ${r.message}`),
    icons.success
  );

  return { stale: stale.length };
}
