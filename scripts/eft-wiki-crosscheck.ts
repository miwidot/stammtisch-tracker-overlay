#!/usr/bin/env tsx
/**
 * Cross-reference reference-vs-tarkov.dev discrepancies against the EFT wiki.
 *
 * `eft:compare` already finds where the local quest reference file (authoritative
 * for numeric quest fields) disagrees with the tarkov.dev API. For each such
 * discrepancy this script pulls the matching wiki page and shows what the wiki
 * says, so you can see whether the wiki backs the reference (eft), the API, or
 * neither. The wiki is largely PVP/regular data, so a wiki match against a PVE
 * reference value is not guaranteed — that's exactly what we're checking.
 *
 * Only the two fields the wiki exposes cleanly are cross-checked:
 *   - minPlayerLevel (wiki "Requirements" level line)
 *   - experience     (wiki "Rewards" EXP line)
 *
 * Usage:
 *   tsx scripts/eft-wiki-crosscheck.ts [eftDir] [--mode pve|regular] [--json out.json]
 *
 * eftDir defaults to ./data/reference. Reuses the wiki fetch/parse from wiki-compare and
 * the shared EFT reference parser.
 */

import {
  isDirectExecution,
  sleep,
  fetchTasks,
  findTaskById,
  printHeader,
  printProgress,
  printSuccess,
  printError,
  bold,
  dim,
  colors,
  icons,
  type TaskData,
} from '../src/lib/index.js';
import { loadReferenceTasks, parseModeArgs, writeJsonOutput } from './lib/eft-cli.js';
import { numericDiscrepancies } from './lib/eft-comparison.js';
import type { EftTask } from './lib/eft-reference.js';
import { fetchWikitext } from './lib/wiki-api.js';
import { parseWikiTask, buildMapAliasMap } from './wiki-compare.js';

const RATE_LIMIT_MS = 500;

type Field = 'minPlayerLevel' | 'experience';

interface Row {
  taskId: string;
  taskName: string;
  field: Field;
  api: number | undefined;
  eft: number;
  wiki: number | undefined;
  /** which source(s) the wiki value agrees with. 'fetch-failed' means the wiki
   * request itself failed (timeout/HTTP error) - distinct from 'no-wiki-value',
   * where the page loaded but didn't carry the field. */
  wikiAgreesWith: 'eft' | 'api' | 'both' | 'neither' | 'no-wiki-value' | 'fetch-failed';
}

/** tarkov.dev wikiLink -> wiki page title. */
export function wikiTitleFor(task: TaskData): string {
  if (task.wikiLink) {
    try {
      const url = new URL(task.wikiLink, 'https://escapefromtarkov.fandom.com');
      const marker = '/wiki/';
      const markerIndex = url.pathname.indexOf(marker);
      const encodedTitle =
        markerIndex === -1 ? undefined : url.pathname.slice(markerIndex + marker.length);
      if (encodedTitle) return decodeURIComponent(encodedTitle);
    } catch {
      // A malformed link should degrade to the task name so one bad row does
      // not abort the entire reference/wiki cross-check.
    }
  }
  return task.name;
}

interface NumericDiscrepancy {
  task: TaskData;
  field: Field;
  api: number;
  eft: number;
}

function buildDiscrepancies(
  eftTasks: Map<string, EftTask>,
  apiTasks: TaskData[]
): NumericDiscrepancy[] {
  const rows: NumericDiscrepancy[] = [];
  for (const eft of eftTasks.values()) {
    const task = findTaskById(apiTasks, eft.id);
    if (!task) continue;
    for (const discrepancy of numericDiscrepancies(eft, task)) {
      rows.push({ task, ...discrepancy });
    }
  }
  return rows;
}

function agreement(
  api: number | undefined,
  eft: number,
  wiki: number | undefined
): Row['wikiAgreesWith'] {
  if (wiki === undefined) return 'no-wiki-value';
  const matchesEft = wiki === eft;
  const matchesApi = api !== undefined && wiki === api;
  if (matchesEft && matchesApi) return 'both';
  if (matchesEft) return 'eft';
  if (matchesApi) return 'api';
  return 'neither';
}

/** Final wiki verdict for a row: a failed fetch is its own state, kept distinct
 * from a page that loaded but lacked the field ('no-wiki-value'). */
export function classifyWiki(
  api: number | undefined,
  eft: number,
  wiki: number | undefined,
  fetchFailed: boolean
): Row['wikiAgreesWith'] {
  return fetchFailed ? 'fetch-failed' : agreement(api, eft, wiki);
}

function colorFor(verdict: Row['wikiAgreesWith']): string {
  switch (verdict) {
    case 'eft':
      return colors.green;
    case 'api':
      return colors.red;
    case 'both':
      return colors.cyan;
    case 'fetch-failed':
      return colors.red;
    default:
      return colors.yellow;
  }
}

function printReport(rows: Row[]): void {
  printHeader('REFERENCE vs TARKOV.DEV — WIKI CROSS-CHECK');

  const byField = new Map<Field, Row[]>();
  for (const r of rows) (byField.get(r.field) ?? byField.set(r.field, []).get(r.field)!).push(r);

  for (const [field, items] of byField) {
    console.log(bold(`\n${field} (${items.length})`));
    for (const r of items) {
      const wikiStr =
        r.wikiAgreesWith === 'fetch-failed'
          ? `${colors.red}(fetch failed)${colors.reset}`
          : r.wiki === undefined
            ? dim('(no wiki value)')
            : `${colorFor(r.wikiAgreesWith)}${r.wiki}${colors.reset}`;
      console.log(
        `  ${r.taskName} ${dim(`(${r.taskId})`)} : ${icons.warning}\n` +
          `     api: ${colors.red}${r.api}${colors.reset}  ` +
          `eft: ${colors.green}${r.eft}${colors.reset}  ` +
          `wiki: ${wikiStr}  ${dim(`→ wiki backs ${r.wikiAgreesWith}`)}`
      );
    }
  }

  const tally = (v: Row['wikiAgreesWith']) => rows.filter((r) => r.wikiAgreesWith === v).length;
  printHeader('SUMMARY');
  console.log(`  Discrepancies cross-checked: ${rows.length}`);
  console.log(`  Wiki backs reference:        ${bold(String(tally('eft')))}`);
  console.log(`  Wiki backs tarkov.dev API:   ${bold(String(tally('api')))}`);
  console.log(
    `  Wiki agrees with both:       ${tally('both')} ${dim('(api==eft, not a real conflict)')}`
  );
  console.log(`  Wiki agrees with neither:    ${tally('neither')}`);
  console.log(`  No usable wiki value:        ${tally('no-wiki-value')}`);
  console.log(`  Wiki fetch failed:           ${tally('fetch-failed')}`);
  console.log();
}

interface CachedWikiPage {
  wikitext?: string;
  failed: boolean;
}

async function fetchWikiPage(title: string): Promise<CachedWikiPage> {
  printProgress(`Fetching wiki: ${title}...`);
  try {
    const result = await fetchWikitext(title);
    return {
      wikitext: result.kind === 'found' ? result.wikitext : undefined,
      failed: result.kind === 'api-error',
    };
  } catch (error) {
    printError(`  wiki fetch failed for ${title}`, error as Error);
    return { failed: true };
  } finally {
    await sleep(RATE_LIMIT_MS);
  }
}

export async function crossCheckWiki(discrepancies: NumericDiscrepancy[]): Promise<Row[]> {
  const mapAliasMap = buildMapAliasMap([]);
  const pages = new Map<string, CachedWikiPage>();
  const rows: Row[] = [];

  for (const { task, field, api, eft } of discrepancies) {
    const title = wikiTitleFor(task);
    let page = pages.get(task.id);
    if (!page) {
      page = await fetchWikiPage(title);
      pages.set(task.id, page);
    }

    let wiki: number | undefined;
    if (page.wikitext) {
      const parsed = parseWikiTask(title, page.wikitext, mapAliasMap);
      wiki = field === 'minPlayerLevel' ? parsed.minPlayerLevel : parsed.rewards.xp;
    }
    rows.push({
      taskId: task.id,
      taskName: task.name,
      field,
      api,
      eft,
      wiki,
      wikiAgreesWith: classifyWiki(api, eft, wiki, page.failed),
    });
  }

  return rows;
}

async function main(): Promise<void> {
  try {
    const opts = parseModeArgs(process.argv.slice(2));

    printProgress(`Parsing quest reference file from ${opts.eftDir}...`);
    const { tasks: eftTasks } = loadReferenceTasks(opts);

    // The reference file is mode-specific; refuse a mismatch so wiki rows
    // aren't built from cross-mode data (loadReferenceTasks already guards it).
    printSuccess(`Parsed ${eftTasks.size} quests from reference file`);

    printProgress(`Fetching ${opts.mode} tasks from tarkov.dev...`);
    const apiTasks = await fetchTasks(opts.mode);
    printSuccess(`Fetched ${apiTasks.length} ${opts.mode} tasks from API`);

    const discrepancies = buildDiscrepancies(eftTasks, apiTasks);
    printSuccess(`Found ${discrepancies.length} numeric discrepancies to cross-check\n`);

    const rows = await crossCheckWiki(discrepancies);
    printReport(rows);

    writeJsonOutput(opts.jsonOut, rows, 'cross-checked rows');

    process.exit(0);
  } catch (error) {
    printError('Error during EFT/wiki cross-check:', error as Error);
    process.exit(1);
  }
}

if (isDirectExecution(import.meta.url)) {
  main();
}
