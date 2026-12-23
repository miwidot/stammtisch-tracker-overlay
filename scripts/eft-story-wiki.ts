#!/usr/bin/env tsx
/**
 * Fetch story-chapter Objectives sections from the EFT wiki (MediaWiki api.php)
 * and parse each line into {text, optional}. Used to overlay player-facing
 * optional/required flags onto the story-chapter objective text.
 *
 * Writes data/eft/story-wiki-objectives.json: { chapterId: [ {text, optional}, ... ] }
 * (derived output, gitignored). Exits non-zero if any chapter fails to parse.
 */

import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { isDirectExecution } from '../src/lib/index.js';
import { fetchWikitext } from './lib/wiki-api.js';

/** chapterId -> wiki page title */
const PAGES: Record<string, string> = {
  tour: 'Tour',
  'falling-skies': 'Falling_Skies',
  batya: 'Batya',
  'the-unheard': 'The_Unheard',
  'blue-fire': 'Blue_Fire',
  'they-are-already-here': 'They_Are_Already_Here',
  'accidental-witness': 'Accidental_Witness',
  'the-labyrinth': 'The_Labyrinth_(story_chapter)',
  'the-ticket': 'The_Ticket',
  boreas: 'Boreas',
};

const LINK_RE = /\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g; // [[A|B]] -> B, [[A]] -> A
const TAG_RE = /<[^>]+>/g; // drop <font>...</font> etc
const OPT_RE = /\(\s*'{2,}\s*optional\s*'{2,}\s*\)/gi;

export interface WikiStoryObjective {
  text: string;
  optional: boolean;
}

/** Strip wiki markup to plain text, and report whether it's optional. */
export function cleanObjectiveLine(line: string): WikiStoryObjective {
  const optional = OPT_RE.test(line);
  OPT_RE.lastIndex = 0;
  let text = line
    .replace(OPT_RE, '')
    .replace(LINK_RE, '$1')
    .replace(TAG_RE, '')
    .replaceAll("'''", '')
    .replaceAll("''", '')
    // TAG_RE only matches a bracket pair, so markup hiding the delimiter
    // survives it and the italic pass can then rebuild a tag: `<''script`
    // becomes `<script`. Drop leftover brackets individually and last, since
    // single characters cannot recombine into a tag.
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ');
  text = text
    .replace(/^[ *:]+/, '')
    .replace(/[ *:]+$/, '')
    .trim();
  return { text, optional };
}

/**
 * A header opening a mutually exclusive branch, e.g.
 * `'''If the [[Armored case]] was given to [[Prapor]]'''` or
 * `===If you accept Mr. Kerman's offer===`.
 *
 * Distinguished from an unconditional sequencing header like
 * `'''Once you have the case'''` or `'''After completing [[Stick to It]]'''`,
 * which apply to every player and therefore close the branch before them.
 */
const CONDITIONAL_HEADER = /^(?:only\s+)?if\b/i;

/** `<hr/>` closes a group of branch alternatives and resumes the trunk. */
const RULE_LINE = /^<hr\s*\/?>/i;

/** Header text without its bold/heading delimiters. */
function headerText(line: string): string {
  return line
    .replace(/^[='\s]+/, '')
    .replace(/[='\s]+$/, '')
    .trim();
}

interface BranchState {
  heading: boolean;
  level: 'heading' | 'bold' | null;
  group: number;
  alt: number;
}

interface ObjectiveEntry {
  text: string;
  inline: boolean;
  group: number;
  alt: number;
  nested: boolean;
}

function endGroup(state: BranchState): void {
  if (state.level !== null) state.group += 1;
  state.level = null;
}

// Consecutive conditional headers share a group. A bold sequencing header
// closes the alternatives but cannot end the conditional heading around it.
function updateBranch(state: BranchState, line: string): void {
  if (RULE_LINE.test(line)) {
    state.heading = false;
    endGroup(state);
    return;
  }
  const heading = line.startsWith('=');
  if (!heading && !line.startsWith("'''")) return;

  const conditional = CONDITIONAL_HEADER.test(headerText(line));
  if (heading) state.heading = conditional;
  if (conditional) {
    state.level = heading ? 'heading' : 'bold';
    state.alt += 1;
  } else {
    endGroup(state);
  }
}

function collectObjectives(section: string): ObjectiveEntry[] {
  const state: BranchState = { heading: false, level: null, group: 0, alt: 0 };
  const entries: ObjectiveEntry[] = [];
  for (const raw of section.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('*')) {
      updateBranch(state, line);
      continue;
    }
    const { text, optional } = cleanObjectiveLine(line);
    if (!text) continue;
    entries.push({
      text,
      inline: optional,
      group: state.group,
      alt: state.heading || state.level === 'bold' ? state.alt : 0,
      nested: state.heading && state.level === 'bold',
    });
  }
  return entries;
}

interface BranchGroup {
  alternatives: Set<number>;
  byText: Map<string, Set<number>>;
}

interface ObjectiveIndex {
  trunk: Set<string>;
  groups: Map<number, BranchGroup>;
}

// Count only alternatives that have objectives, and count each alternative
// once per step even if the page repeats a bullet.
function indexObjectives(entries: ObjectiveEntry[]): ObjectiveIndex {
  const trunk = new Set<string>();
  const groups = new Map<number, BranchGroup>();
  for (const entry of entries) {
    const key = entry.text.toLowerCase();
    if (entry.alt === 0) {
      if (!entry.inline) trunk.add(key);
      continue;
    }
    let group = groups.get(entry.group);
    if (!group) {
      group = { alternatives: new Set(), byText: new Map() };
      groups.set(entry.group, group);
    }
    group.alternatives.add(entry.alt);
    const matches = group.byText.get(key) ?? new Set<number>();
    matches.add(entry.alt);
    group.byText.set(key, matches);
  }
  return { trunk, groups };
}

function isOptional(entry: ObjectiveEntry, index: ObjectiveIndex): boolean {
  // An explicit marker applies even when the same wording is required later.
  if (entry.inline) return true;
  const key = entry.text.toLowerCase();
  if (entry.alt === 0 || index.trunk.has(key)) return false;

  // Converging inside one ending only makes the step necessary in that ending.
  if (entry.nested) return true;
  const group = index.groups.get(entry.group);
  if (!group || group.alternatives.size < 2) return true;
  return group.byText.get(key)?.size !== group.alternatives.size;
}

export function parseObjectives(wikitext: string): WikiStoryObjective[] {
  const match = /==\s*Objectives\s*==([\s\S]*?)(\n==[^=]|$)/.exec(wikitext);
  if (!match) return [];

  const entries = collectObjectives(match[1]);
  const index = indexObjectives(entries);
  return entries.map((entry) => ({ text: entry.text, optional: isOptional(entry, index) }));
}

async function main(): Promise<void> {
  const outDir = join('data', 'eft');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'story-wiki-objectives.json');

  const result: Record<string, WikiStoryObjective[]> = {};
  const failures: string[] = [];

  for (const [chapterId, title] of Object.entries(PAGES)) {
    try {
      const wiki = await fetchWikitext(title, {
        userAgent: 'tarkov-data-overlay story extractor',
        timeoutMs: 30_000,
      });
      if (wiki.kind !== 'found') {
        throw new Error(`${title}: ${wiki.info ?? 'no wikitext in response'}`);
      }
      const { wikitext } = wiki;
      const objectives = parseObjectives(wikitext);
      if (objectives.length === 0) {
        throw new Error('no objectives parsed from Objectives section');
      }
      result[chapterId] = objectives;
      const optionalCount = objectives.filter((o) => o.optional).length;
      console.error(
        `  ${chapterId.padEnd(22)} ${String(objectives.length).padStart(3)} objectives (${optionalCount} optional)`
      );
    } catch (error) {
      console.error(`  ${chapterId.padEnd(22)} FAILED: ${(error as Error).message}`);
      failures.push(chapterId);
    }
  }

  writeFileSync(outPath, JSON.stringify(result, null, 2));
  console.error(`wrote ${outPath}`);

  if (failures.length > 0) {
    // Fail loud: an empty/partial wiki set silently mislabels optionals
    // downstream, so do not let the pipeline continue on a clean exit.
    console.error(`error: ${failures.length} chapter(s) failed: ${failures.join(', ')}`);
    process.exit(1);
  }
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
