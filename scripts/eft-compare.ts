/**
 * Compare a local EFT quest reference file against tarkov.dev API data.
 *
 * The reference file is the authoritative source for the *structured / numeric*
 * quest fields:
 *   - experience reward
 *   - minPlayerLevel (Level start condition)
 *   - objective counts (condition `value`, keyed by condition id == tarkov.dev
 *     objective id)
 *
 * Objective *description wording* is normally synthesized by tarkov.dev / the
 * wiki. An enriched reference variant (filename contains `rollinglatest.modified`)
 * additionally embeds a per-quest `localization.en` block that carries the
 * canonical objective text (keyed by condition id). When present,
 * `--descriptions` compares that canonical text against tarkov.dev. This is
 * noisier than the numeric checks (tarkov.dev intentionally rephrases some
 * objectives) so it is opt-in and best used to audit existing description
 * overrides rather than as a fix list.
 *
 * The reference file is per game-mode, so compare against the matching
 * tarkov.dev mode.
 *
 * Usage:
 *   tsx scripts/eft-compare.ts [eftDir] [--mode pve|regular] [--descriptions] [--json out.json]
 *
 * eftDir defaults to ./data/reference. The reference file is auto-detected by the
 * `quest_list` filename fragment (the enriched variant is preferred).
 */

import {
  isDirectExecution,
  fetchTasks,
  printHeader,
  printProgress,
  printSuccess,
  printError,
  bold,
  dim,
  colors,
  icons,
} from '../src/lib/index.js';
import { loadReferenceTasks, parseModeArgs, writeJsonOutput } from './lib/eft-cli.js';
import { compare, type Discrepancy } from './lib/eft-comparison.js';

export function groupDiscrepancies(discrepancies: Discrepancy[]): Map<string, Discrepancy[]> {
  const byField = new Map<string, Discrepancy[]>();
  for (const d of discrepancies) {
    const key = d.field.replace(/^objective\[.*\]\./, 'objective.');
    const items = byField.get(key);
    if (items) items.push(d);
    else byField.set(key, [d]);
  }
  return byField;
}

export function formatDiscrepancy(d: Discrepancy): string {
  const task = `  ${d.taskName} ${dim(`(${d.taskId})`)}`;
  const api = `api: ${colors.red}${d.api}${colors.reset}`;
  const eft = `eft: ${colors.green}${d.eft}${colors.reset}`;
  if (d.field.endsWith('.description')) {
    const objId = d.field.replace(/^objective\[(.*)\]\.description$/, '$1');
    return `${task} ${dim(objId)} : ${icons.warning}\n     ${api}\n     ${eft}`;
  }
  const count = d.field.endsWith('.count') ? `  ${dim(d.field)}` : '';
  return `${task} : ${icons.warning}\n     ${api}  ${eft}${count}`;
}

export function printReport(
  discrepancies: Discrepancy[],
  matched: number,
  apiMissing: number
): void {
  printHeader('REFERENCE vs TARKOV.DEV');
  for (const [field, items] of groupDiscrepancies(discrepancies)) {
    console.log(bold(`\n${field} (${items.length})`));
    for (const d of items) console.log(formatDiscrepancy(d));
  }

  printHeader('SUMMARY');
  console.log(`  Matched tasks (reference ∩ api): ${matched}`);
  console.log(`  In reference but not in api:     ${apiMissing}`);
  console.log(`  Discrepancies:              ${bold(String(discrepancies.length))}`);
  console.log();
}

/** Both comparisons must validate the reference before fetching the matching API mode. */
export async function loadComparisonTasks(opts: ReturnType<typeof parseModeArgs>) {
  printProgress(`Parsing quest reference file from ${opts.eftDir}...`);
  const { tasks: eftTasks } = loadReferenceTasks(opts);
  printSuccess(`Parsed ${eftTasks.size} quests from reference file`);

  printProgress(`Fetching ${opts.mode} tasks from tarkov.dev...`);
  const apiTasks = await fetchTasks(opts.mode);
  printSuccess(`Fetched ${apiTasks.length} ${opts.mode} tasks from API`);
  return { eftTasks, apiTasks };
}

async function main(): Promise<void> {
  try {
    const opts = parseModeArgs(process.argv.slice(2), ['--descriptions']);
    const { eftTasks, apiTasks } = await loadComparisonTasks(opts);
    console.log();

    const { discrepancies, matched, apiMissing } = compare(eftTasks, apiTasks, {
      descriptions: opts.flags.has('--descriptions'),
    });
    printReport(discrepancies, matched, apiMissing);

    writeJsonOutput(opts.jsonOut, discrepancies, 'discrepancies');

    process.exit(0);
  } catch (error) {
    printError('Error during EFT comparison:', error as Error);
    process.exit(1);
  }
}

if (isDirectExecution(import.meta.url)) {
  main();
}
