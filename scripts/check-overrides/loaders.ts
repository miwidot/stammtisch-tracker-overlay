import {
  getProjectPaths,
  type TaskOverride,
  loadJson5File,
  type TaskAddition,
  type GameMode,
  loadDivergenceRegistry,
} from '../../src/lib/index.js';
import { join } from 'path';
import { existsSync, readFileSync, readdirSync } from 'fs';
import {
  resolveReferenceFile,
  resolveReferenceDirectory,
  referenceDirectory,
} from '../local-reference.js';

export const { srcDir, rootDir } = getProjectPaths();

/**
 * Load task overrides from source file
 */
export function loadTaskOverrides(): Record<string, TaskOverride> {
  const filePath = join(srcDir, 'overrides', 'tasks.json5');
  return loadJson5File<Record<string, TaskOverride>>(filePath);
}

/**
 * Load task additions from source file
 */
export function loadTaskAdditions(): Record<string, TaskAddition> {
  const filePath = join(srcDir, 'additions', 'tasksAdd.json5');
  return loadJson5File<Record<string, TaskAddition>>(filePath);
}

export type EditionData = {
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

export const loadModeTaskOverrides = (mode: GameMode) =>
  loadModeFile<TaskOverride>(join('overrides', 'modes', mode, 'tasks.json5'));

export const loadModeTaskAdditions = (mode: GameMode) =>
  loadModeFile<TaskAddition>(join('additions', 'modes', mode, 'tasksAdd.json5'));

/**
 * Load edition additions from source file
 */
export function loadEditions(): Record<string, EditionData> {
  const filePath = join(srcDir, 'additions', 'editions.json5');
  return loadJson5File<Record<string, EditionData>>(filePath);
}

/**
 * Load an optional src/ JSON5 file, returning {} when it does not exist.
 *
 * Existing templates must contain a JSON5 value. Use {} with optional
 * comments for an empty template, as required by validate and build.
 */
export function loadOptional<T = unknown>(...segments: string[]): Record<string, T> {
  const filePath = join(srcDir, ...segments);
  if (!existsSync(filePath)) return {};
  return loadJson5File<Record<string, T>>(filePath);
}

/** Load the mode-divergence registry (tooling-only; never built into dist). */
export const loadDivergences = () =>
  loadDivergenceRegistry(join(srcDir, 'divergences', 'tasks.json5'));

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
  const reference = loadStoryReferences(eftDir);
  return reference ? new Set([...reference.questIds, ...reference.chapterIds]) : null;
}

/** Keep the two sources separate so a missing chapter capture is not treated as negative evidence. */
export function loadStoryReferences(eftDir?: string) {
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

  return { questIds: ids, chapterIds: new Set(loadReferenceChapterIds(eftDir, files)) };
}

function addChapterId(ids: Set<string>, id: unknown) {
  if (typeof id === 'string' && id.trim()) ids.add(id);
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
      addChapterId(ids, chapter?.ChapterId);
    }
  }
  return [...ids];
}
