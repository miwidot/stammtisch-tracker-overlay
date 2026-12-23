import {
  type TaskDivergence,
  printHeader,
  SUPPORTED_GAME_MODES,
  printCountSection,
  icons,
  type DivergenceResult,
  dim,
  categorizeDivergenceResults,
} from '../../src/lib/index.js';
import { printInformationalSection } from './summary.js';

/**
 * Report the mode-divergence registry against every recorded upstream mode.
 *
 * This is the check that catches a mirror-direction flip. `OVERRIDE_MISSING`
 * means consumers of that mode are being served a value we know is wrong.
 * `OVERRIDE_REDUNDANT` entries are deliberate guards and are reported for
 * visibility only - retiring them is what let the last regression through.
 */
export function printDivergenceCoverage(registry: Record<string, TaskDivergence>): void {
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

  printInformationalSection(
    'Unverified mode values (capture/proof needed; not assumed from upstream)',
    'yellow',
    missing,
    icons.warning
  );
}

export function printDivergenceReport(results: DivergenceResult[]): { actionable: number } {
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

  printInformationalSection(
    'Overrides doing necessary work',
    'green',
    grouped.active.map(describe),
    icons.success
  );
  printInformationalSection(
    'Redundant guards - upstream currently correct, KEEP for flip protection',
    'cyan',
    grouped.redundant.map(describe),
    icons.info
  );
  printInformationalSection(
    'Upstream already correct, no override needed',
    'green',
    grouped.upstreamCorrect.map(
      (r) =>
        `${r.taskName} (${r.taskId}) ${r.mode}.${r.field} = ${formatDivergenceValue(r.upstream)}`
    ),
    icons.success
  );

  if (grouped.notInMode.length > 0) {
    printInformationalSection(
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
