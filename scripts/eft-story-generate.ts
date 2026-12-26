#!/usr/bin/env tsx
/**
 * Generate story-chapter data from the local quest reference, applying
 * wiki-verified optional/required flags.
 *
 * Sources (by authority):
 * - Local quest reference (pinned by scripts/story-reference.lock.json; see
 *   loadReference): objective existence, text, and stable ids. A chapter
 *   is a named storyline quest on the narrator trader
 *   (67f7af56c117b6140af2a607); its objective conditions are ordered sub-quest
 *   refs whose own conditions carry the text. The objective condition id is used
 *   as the stable objective id so consumers that persist completion per id are
 *   not broken by wording/order changes on regeneration.
 * - EFT wiki (data/eft/story-wiki-objectives.json via scripts/eft-story-wiki.ts):
 *   the player-facing optional/required distinction, matched by fuzzy text.
 * - Reviewed SPT pickup locations keyed by quest, condition, type and item.
 * - Curated (scripts/story-chapter-meta.json): chapter id/name/order/wikiLink/
 *   activation/requirements, stable-id narrative ordering, stage unlocks and
 *   evidenced optional corrections. Objective existence is NOT curated -
 *   every chapter is derived from the reference so that no objective ships a
 *   fabricated id.
 *
 * Generation is local-only: the capture lives under the gitignored data/reference/, so CI
 * and contributors without it cannot regenerate. What makes the committed output
 * auditable anyway is the lock file, which pins the exact capture by SHA-256
 * (plus client version, mode, capture time and resolution counts). A different
 * capture cannot silently take over: it either fails the hash check or shows up
 * as a lock diff in the same commit.
 *
 * Emits final storyChapters JSON to stdout. Deterministic given the inputs.
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import Ajv from 'ajv';
import { isDirectExecution, STORY_ENDINGS, type StoryObjective } from '../src/lib/index.js';
import {
  assertStoryObjectiveParents,
  isStoryObjectiveParent,
} from '../src/lib/story-objective-parents.js';
import { sequenceRatio } from './lib/sequence-matcher.js';
import { commitStoryReferenceLock } from './lib/story-lock.js';
import {
  CHAPTER_QUEST_ID,
  expandChapterObjectives,
  indexQuests,
  type ChapterExpansion,
  type ExpandedObjective,
  type JsonRecord,
} from './lib/story-objectives.js';
import { locationKey, markerData, readLocations } from './lib/story-locations.js';
import { loadReference } from './lib/story-reference.js';

export {
  commitStoryReferenceLock,
  inspectStagedReferenceLock,
  LOCK,
  pendingLockSidecar,
  promoteStoryReferenceLock,
  STORY_SHARED_MODES,
  type StagedLockInspection,
} from './lib/story-lock.js';
export {
  bareId,
  exclusiveCounterparts,
  expandChapterObjectives,
  indexQuests,
  isUnresolvedAnnotation,
  mergeStoryReferences,
  unwrapAnnotatedText,
} from './lib/story-objectives.js';
export {
  loadReference,
  rankStoryReferences,
  storyReferenceCandidates,
} from './lib/story-reference.js';

const META = 'scripts/story-chapter-meta.json';
const WIKI = 'data/eft/story-wiki-objectives.json';
export const NARRATOR_TRADER = '67f7af56c117b6140af2a607';
const MATCH_THRESHOLD = 0.6;
const MIN_MATCH_PCT = 75; // fail generation if a chapter's wiki match drops below this

interface WikiObjective {
  text: string;
  optional: boolean;
}

/** Normalize objective text for fuzzy matching: collapse numbers, keep letters. */
export function normalizeStoryText(text: string): string {
  let out = text.toLowerCase();
  out = out.replace(/\b\d[\d,]*\b/g, '#'); // collapse numbers
  out = out.replace(/[^a-z# ]/g, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Return {optional, ratio} for the closest wiki match.
 *
 * When the best match is below MATCH_THRESHOLD the objective is treated as
 * required, returning {optional: false, ratio} so the caller can log match
 * quality.
 */
export function matchOptional(
  text: string,
  wikiObjectives: WikiObjective[]
): { optional: boolean; ratio: number } {
  const normalized = normalizeStoryText(text);
  let bestRatio = 0.0;
  let best: WikiObjective | undefined;
  for (const wiki of wikiObjectives) {
    const ratio = sequenceRatio(normalized, normalizeStoryText(wiki.text));
    if (ratio > bestRatio) {
      bestRatio = ratio;
      best = wiki;
    }
  }
  if (best && bestRatio >= MATCH_THRESHOLD) {
    return { optional: Boolean(best.optional), ratio: bestRatio };
  }
  return { optional: false, ratio: bestRatio };
}

function correctedObjectiveText(
  meta: JsonRecord,
  objective: ExpandedObjective,
  field: 'description' | 'wikiMatchText'
): string {
  return meta.objectiveDescriptionCorrections?.[objective.id]?.[field] ?? objective.text;
}

function correctedObjectiveOptional(meta: JsonRecord, id: string, fallback: boolean): boolean {
  return meta.objectiveOptionalCorrections?.[id]?.optional ?? fallback;
}

/** Resolve against the final optional flags, after wiki matching and corrections. */
export function attachStoryObjectiveParents(
  objectives: StoryObjective[],
  expanded: ExpandedObjective[]
): { linked: number; unresolved: string[] } {
  const byId = new Map(objectives.map((objective) => [objective.id, objective]));
  const parents = new Map(expanded.map((objective) => [objective.id, objective.parentObjectiveId]));
  const unresolved: string[] = [];
  let linked = 0;
  for (const objective of objectives.filter((entry) => entry.type === 'optional')) {
    const parentId = parents.get(objective.id);
    if (!parentId) continue;
    if (!isStoryObjectiveParent(objective, byId.get(parentId))) {
      unresolved.push(`${objective.id} -> ${parentId}`);
      continue;
    }
    objective.parentObjectiveId = parentId;
    linked += 1;
  }
  return { linked, unresolved };
}

export function objectiveCompletionPolicy(meta: JsonRecord, id: string): 'tutorial' | undefined {
  const entry = meta.objectiveCompletionPolicies?.[id];
  if (entry === undefined) return undefined;
  if (
    entry?.policy !== 'tutorial' ||
    typeof entry.evidence !== 'string' ||
    !entry.evidence.trim()
  ) {
    throw new Error(`Invalid evidenced completion policy for story objective ${id}`);
  }
  return entry.policy;
}

function attachObjectiveMetadata(
  emitted: JsonRecord,
  objective: ExpandedObjective,
  meta: JsonRecord
): void {
  if (objective.endingId) emitted.endingId = objective.endingId;
  const completionPolicy = objectiveCompletionPolicy(meta, objective.id);
  if (completionPolicy) emitted.completionPolicy = completionPolicy;
  const unlocks = meta.objectiveUnlocks?.[objective.id];
  if (unlocks) emitted.unlocks = unlocks;
}

function warnUnresolvedCuratedObjectives(
  chapterId: string,
  meta: JsonRecord,
  objectives: ExpandedObjective[]
): void {
  const known = new Set(objectives.map((objective) => objective.id));
  const curated = new Set<string>([
    ...(meta.objectiveOrder ?? []),
    ...Object.entries<string>(meta.objectiveOrderBefore ?? {}).flat(),
    ...Object.keys(meta.objectiveUnlocks ?? {}),
    ...Object.keys(meta.objectiveOptionalCorrections ?? {}),
    ...Object.keys(meta.objectiveCompletionPolicies ?? {}),
  ]);
  const missing = [...curated].filter((id) => !known.has(id));
  if (missing.length > 0) {
    console.error(
      `warning: ${chapterId} curated objective IDs unresolved in reference: ${missing.join(', ')}`
    );
  }
}

function orderChapterObjectives(
  objectives: ExpandedObjective[],
  meta: JsonRecord
): ExpandedObjective[] {
  const narrativeOrder: string[] = meta.objectiveOrder ?? [];
  const rankById = new Map(narrativeOrder.map((id, index) => [id, index]));
  const rank = (id: string): number => rankById.get(id) ?? narrativeOrder.length;
  const orderedObjectives = objectives.slice().sort((a, b) => rank(a.id) - rank(b.id));
  // Move only the explicitly curated objectives within the generated order.
  for (const [id, before] of Object.entries<string>(meta.objectiveOrderBefore ?? {})) {
    const source = orderedObjectives.findIndex((objective) => objective.id === id);
    const target = orderedObjectives.findIndex((objective) => objective.id === before);
    if (source < 0 || target < 0 || source === target) continue;
    const [objective] = orderedObjectives.splice(source, 1);
    orderedObjectives.splice(source < target ? target - 1 : target, 0, objective);
  }
  return orderedObjectives;
}

interface ChapterStats {
  objectives: number;
  matched: number;
  optional: number;
  wiki: number;
  linked: number;
}

function buildObjectives(
  chapterId: string,
  meta: JsonRecord,
  expansion: ChapterExpansion,
  wikiObjectives: WikiObjective[]
): { objectives: StoryObjective[]; stats: ChapterStats } {
  let matched = 0;
  let optionalCount = 0;
  warnUnresolvedCuratedObjectives(chapterId, meta, expansion.objectives);
  const orderedObjectives = orderChapterObjectives(expansion.objectives, meta);
  const objectives = orderedObjectives.map((objective) => {
    const description = correctedObjectiveText(meta, objective, 'description');
    const wikiMatchText = correctedObjectiveText(meta, objective, 'wikiMatchText');
    const match = matchOptional(wikiMatchText, wikiObjectives);
    const optional = correctedObjectiveOptional(meta, objective.id, match.optional);
    const ratio = match.ratio;
    if (ratio >= MATCH_THRESHOLD) matched += 1;
    if (optional) optionalCount += 1;
    const emitted: StoryObjective = {
      id: objective.id,
      type: optional ? 'optional' : 'main',
      description,
      sourceQuestId: objective.sourceQuestId,
    };
    attachObjectiveMetadata(emitted, objective, meta);
    return emitted;
  });
  const parents = attachStoryObjectiveParents(objectives, expansion.objectives);
  if (parents.unresolved.length > 0) {
    console.error(
      `warning: ${chapterId} unresolved optional parents (left ungrouped): ${parents.unresolved.join(', ')}`
    );
  }
  const stats = {
    objectives: objectives.length,
    matched,
    optional: optionalCount,
    wiki: wikiObjectives.length,
    linked: parents.linked,
  };
  return { objectives, stats };
}

function chapterCoverage(expansion: ChapterExpansion) {
  const { missingObjectiveTexts, referencedSubquests, resolvedSubquests } = expansion;
  return {
    referencedSubquests: referencedSubquests.length,
    resolvedSubquests: resolvedSubquests.length,
    ...(missingObjectiveTexts > 0 ? { missingObjectiveTexts } : {}),
    partial: resolvedSubquests.length < referencedSubquests.length || missingObjectiveTexts > 0,
  };
}

function chapterEndings(expansion: ChapterExpansion, objectives: StoryObjective[]) {
  // A chapter that references ending gate sub-quests owns those endings, so
  // restate the whole branch set from client/ending_list with the real ids -
  // including the gates this capture could not resolve, which report zero
  // objectives instead of disappearing.
  const referenced = new Set(expansion.referencedSubquests);
  const resolved = new Set(expansion.resolvedSubquests);
  return STORY_ENDINGS.filter((ending) => referenced.has(ending.gateQuestId)).map((ending) => ({
    id: ending.id,
    systemName: ending.systemName,
    gateQuestId: ending.gateQuestId,
    objectiveCount: objectives.filter((objective) => objective.endingId === ending.id).length,
    resolvedInReference: resolved.has(ending.gateQuestId),
  }));
}

function buildChapter(
  chapterId: string,
  meta: JsonRecord,
  expansion: ChapterExpansion,
  objectives: StoryObjective[]
): JsonRecord {
  const chapter: JsonRecord = {
    id: meta.id,
    name: meta.name,
    normalizedName: meta.normalizedName,
    wikiLink: meta.wikiLink,
    order: meta.order,
    chapterQuestId: CHAPTER_QUEST_ID[chapterId],
    referenceCoverage: chapterCoverage(expansion),
    autoStart: meta.autoStart ?? false,
    chapterRequirements: meta.chapterRequirements ?? [],
  };
  if (meta.activation) {
    chapter.activation = meta.activation;
  }
  chapter.description = meta.description ?? null;
  chapter.notes = meta.notes ?? null;
  chapter.objectives = objectives;
  if (expansion.exclusivePairs.length > 0) {
    chapter.mutuallyExclusiveQuestPairs = expansion.exclusivePairs;
  }

  const endings = chapterEndings(expansion, objectives);
  if (endings.length > 0) chapter.endings = endings;

  addChapterRewards(chapter, meta);
  return chapter;
}

function addChapterRewards(chapter: JsonRecord, meta: JsonRecord): void {
  chapter.rewards = meta.rewards ?? null;
  chapter.mapUnlocks = meta.mapUnlocks ?? [];
  chapter.traderUnlocks = meta.traderUnlocks ?? [];
  if (meta.questUnlocks) {
    chapter.questUnlocks = meta.questUnlocks;
  }
}

function loadWikiObjectives(): Record<string, WikiObjective[]> {
  const wiki: Record<string, WikiObjective[]> = existsSync(WIKI)
    ? JSON.parse(readFileSync(WIKI, 'utf-8'))
    : {};
  if (Object.keys(wiki).length === 0) {
    console.error(
      'warning: data/eft/story-wiki-objectives.json missing; run scripts/eft-story-wiki.ts ' +
        "first (all objectives will be 'main')"
    );
  }

  return wiki;
}

function reportMatchStats(
  stats: Record<string, ChapterStats>,
  out: Record<string, JsonRecord>
): void {
  console.error('chapter match stats (eft objs / wiki-matched / optional / sub-quest coverage):');
  const low: Array<[string, number]> = [];
  for (const [chapterId, s] of Object.entries(stats)) {
    const pct = Math.floor((100 * s.matched) / Math.max(s.objectives, 1));
    const coverage = out[chapterId]?.referenceCoverage;
    console.error(
      `  ${chapterId.padEnd(22)} objs=${String(s.objectives).padStart(3)} ` +
        `matched=${String(pct).padStart(3)}% optional=${String(s.optional).padStart(2)} ` +
        `wiki=${String(s.wiki).padStart(3)} ` +
        `parents=${String(s.linked).padStart(2)} ` +
        `subquests=${coverage?.resolvedSubquests}/${coverage?.referencedSubquests}`
    );
    // A chapter that no longer matches the wiki means wording drift has
    // degraded optional/required accuracy; fail generation so it is caught
    // now rather than shipped silently. Zero resolvable objectives (e.g. a
    // broken CHAPTER_QUEST_ID mapping) is an even harder failure. Current
    // chapters match >=86%.
    if (s.objectives === 0 || pct < MIN_MATCH_PCT) {
      low.push([chapterId, pct]);
    }
  }

  if (low.length > 0) {
    const detail = low.map(([chapterId, pct]) => `${chapterId} (${pct}%)`).join(', ');
    console.error(`error: wiki match below ${MIN_MATCH_PCT}% for: ${detail}`);
    process.exit(1);
  }
}

function validateChapters(out: Record<string, JsonRecord>): void {
  // Validate against the same schema `eft-story-write.ts` enforces before it
  // persists the artifact. Without this the lock could be pinned here and the
  // downstream writer still reject the data, leaving the committed lock pointing
  // at a capture whose output never landed.
  const schema = JSON.parse(
    readFileSync(join('src', 'schemas', 'story-chapter.schema.json'), 'utf-8')
  );
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
  if (!validate(out)) {
    console.error('error: generated story chapters fail story-chapter.schema.json:');
    for (const error of (validate.errors ?? []).slice(0, 20)) {
      console.error(`  ${error.instancePath} ${error.message}`);
    }
    process.exit(1);
  }

  assertStoryObjectiveParents(out);
}

function main(): void {
  const byId = indexQuests(loadReference());
  const curated: Record<string, JsonRecord> = JSON.parse(readFileSync(META, 'utf-8'));
  const wiki = loadWikiObjectives();

  const stats: Record<string, ChapterStats> = {};
  const out: Record<string, JsonRecord> = {};
  const chapterIds = Object.keys(curated).sort((a, b) => curated[a].order - curated[b].order);
  for (const chapterId of chapterIds) {
    const meta = curated[chapterId];
    const expansion = expandChapterObjectives(CHAPTER_QUEST_ID[chapterId], byId);
    const emitted = buildObjectives(chapterId, meta, expansion, wiki[chapterId] ?? []);
    stats[chapterId] = emitted.stats;
    out[chapterId] = buildChapter(chapterId, meta, expansion, emitted.objectives);
  }

  const locations = readLocations();
  const objectives: StoryObjective[] = Object.values(out).flatMap((chapter) => chapter.objectives);
  const known = new Set(objectives.map((objective) => objective.id));
  for (const objective of objectives) {
    const conditions = byId.get(objective.sourceQuestId)!.conditions.AvailableForFinish;
    const condition = conditions.find((entry: JsonRecord) => entry.id === objective.id);
    const key = locationKey(objective.sourceQuestId, condition);
    if (!key || !locations[key]) continue;
    const data = markerData(condition, locations[key], known);
    if (!data) throw new Error('Unresolved story visibility for ' + objective.id);
    Object.assign(objective, data);
    delete locations[key];
  }
  if (Object.keys(locations).length)
    throw new Error('Stale story locations. Re-run eft:story-locations.');
  reportMatchStats(stats, out);
  validateChapters(out);
  const payload = JSON.stringify(out, null, 2);

  // Every chapter validated and the output satisfies the schema the writer
  // applies, so a staged re-pin is now safe to record. It is bound to this exact
  // payload and only applied by the writer once the artifact is on disk.
  commitStoryReferenceLock(createHash('sha256').update(payload).digest('hex'));

  process.stdout.write(payload);
}

if (isDirectExecution(import.meta.url)) {
  main();
}
