import { STORY_ENDINGS } from '../../src/lib/index.js';

export type JsonRecord = Record<string, any>;

export const CHAPTER_QUEST_ID: Record<string, string> = {
  tour: '68cbd33676fe74b1e80bfd91',
  'falling-skies': '68cbcdc4c964ab83cc0c928e',
  batya: '68da36cf7cff54fc6109874a',
  'the-unheard': '6900927ab7d28358f80b9421',
  'blue-fire': '68e784b7fa3f1fa3770094ba',
  'they-are-already-here': '6903d779fdfc4078740a4bd0',
  'accidental-witness': '69052e18e680c2d3e3034d3a',
  'the-labyrinth': '68e3a35002661eb2d30ce387',
  'the-ticket': '68da33fe00868edcb6025ac4',
  boreas: '69d38381cea4b428690ea1d9',
};

/**
 * Every chapter's objectives are derived from the reference, so every objective
 * id in the output is a real client condition id.
 *
 * The Ticket used to be exempt (its objectives were kept verbatim from
 * `story-chapter-meta.json`) so that hand-written branching notes could be
 * preserved. That cost 44 fabricated ids of the form `the-ticket-main-1`, which
 * a consumer cannot align to anything in its database - the exact failure the
 * "use the real source objective id" rule exists to prevent. The fabricated ids
 * also anchored `mutuallyExclusiveWith` and `endingId`, so the branching data
 * was self-referential rather than tied to game data.
 *
 * Deriving The Ticket from the reference instead loses nothing real, but it does
 * change what the branch model can claim, so the branch structure is emitted
 * from game data too:
 * - `endings` restates all four `client/ending_list` endings at chapter level
 *   with their real ids and gate sub-quests, each carrying how many objectives
 *   the capture attributes to it.
 * - `referenceCoverage` reports referenced vs resolved sub-quests, because the
 *   client only returns a story sub-quest template once the player has reached
 *   it (The Ticket resolves 35 of its 88 sub-quest references).
 * - `mutuallyExclusiveQuestPairs` is derived from the capture's own condition
 *   graph (see `exclusiveCounterparts`), not from curated slugs. These exclude
 *   quest completions, not partial progress on individual objectives.
 */

const ID_RE = /[0-9a-fA-F]{24}/;

/** Quest status codes used by the client's conditions (see eft-normalize.ts). */
const STATUS_STARTED = 2;
const STATUS_COMPLETE = 4;
const STATUS_FAIL = 5;

/**
 * Sub-quests that cannot both be completed alongside `quest`, as the capture
 * states it. Two condition shapes prove exclusivity:
 *
 * - `Fail` / `Quest` with the counterpart's `complete` (or `started`) status:
 *   completing that quest fails this one.
 * - `AvailableForStart` / `Quest` with only the counterpart's `fail` status:
 *   this quest is reachable only after that one failed.
 *
 * A `Fail` condition on the counterpart's *fail* status is cascade failure, not
 * exclusivity, so it is excluded - a chain that dies with its predecessor is not
 * an alternative to it.
 */
export function exclusiveCounterparts(quest: JsonRecord | undefined): string[] {
  const out: string[] = [];
  const conditions = quest?.conditions ?? {};
  const add = (condition: JsonRecord, statuses: number[]): void => {
    if (condition?.conditionType !== 'Quest') return;
    const status: number[] = Array.isArray(condition.status) ? condition.status : [];
    if (!statuses.some((wanted) => status.includes(wanted))) return;
    const id = conditionTargetId(condition.target);
    if (id && !out.includes(id)) out.push(id);
  };
  for (const condition of conditions.Fail ?? []) {
    add(condition, [STATUS_COMPLETE, STATUS_STARTED]);
  }
  for (const condition of conditions.AvailableForStart ?? []) {
    const status: number[] = Array.isArray(condition?.status) ? condition.status : [];
    // Failure must be the only accepted state. Accepting started (or any other
    // state) also permits progress without the counterpart having failed.
    if (status.length === 0 || !status.every((value) => value === STATUS_FAIL)) continue;
    add(condition, [STATUS_FAIL]);
  }
  return out;
}

export interface ExpandedObjective {
  id: string;
  text: string;
  sourceQuestId: string;
  parentObjectiveId?: string;
  endingId?: string;
}

export interface ChapterExpansion {
  objectives: ExpandedObjective[];
  missingObjectiveTexts: number;
  /** Distinct sub-quest ids the chapter quest references. */
  referencedSubquests: string[];
  /** Referenced sub-quests whose templates the capture resolved. */
  resolvedSubquests: string[];
  /**
   * Sub-quest pairs the capture proves cannot both be completed, as sorted
   * `[a, b]` tuples. Only pairs where both sides are resolved sub-quests of this
   * chapter are kept, bounding the model to resolved chapter sub-quests. The
   * capture also states exclusivity against ordinary tasks (The Ticket's
   * "Choose Your Friends Wisely", Boreas' "Hangover"), which remains outside this
   * chapter-local model. Pairs exclude completed quests, not their individual
   * objectives: partial progress can exist on both sides.
   */
  exclusivePairs: Array<[string, string]>;
}

const ENDING_BY_GATE_QUEST = new Map<string, (typeof STORY_ENDINGS)[number]>(
  STORY_ENDINGS.map((ending) => [ending.gateQuestId, ending])
);

/** Extract a bare 24-hex id from a value that may be wrapped as `[id] Name`. */
export function bareId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = ID_RE.exec(value);
  return match ? match[0] : null;
}

/**
 * Codepoint ordering, used wherever output order must not vary.
 * `String.localeCompare` depends on the runtime's locale/ICU data, so it cannot
 * back a reproducibility guarantee.
 */
export function byCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Undo the enriched capture's annotation wrapper on a localized string.
 *
 * The enrichment tool rewrites values as `[<original>] <resolved>` - the same
 * convention `bareId` already unwraps for ids (`_id: '[68da33fe…] The Ticket'`).
 * It reaches objective text too: The Ticket's final objective arrives as
 * `[Escape from Tarkov] ESCAPE FROM TARKOV`, and the plain 1.1 PvE capture
 * (unannotated) gives that same objective id the text `Escape from Tarkov`, so
 * the bracketed half is the client's value and the tail is the tool's lookup.
 *
 * When the brackets are empty (`[] Experience bonus {0}`, the tool's marker for
 * a string it could not resolve) there is no original to recover, so the value
 * is returned untouched rather than replaced with the unrelated tail.
 */
export function unwrapAnnotatedText(text: string): string {
  const match = /^\[([^\]]*)\]\s*(.*)$/s.exec(text);
  if (!match) return text;
  const original = match[1].trim();
  return original.length > 0 ? original : text;
}

/**
 * True when a localized string is the enrichment tool's unresolved marker.
 *
 * `[] Experience bonus {0}` means the tool could not resolve the string, so the
 * bracketed original is absent and the tail is an unrelated lookup.
 * {@link unwrapAnnotatedText} deliberately returns such a value untouched
 * because there is nothing to recover - which means callers must not treat it as
 * usable objective text. Emitting it would ship the marker as an objective
 * description while still counting the objective as resolved, letting a chapter
 * report complete coverage over text the capture never actually provided.
 */
export function isUnresolvedAnnotation(text: string): boolean {
  const match = /^\[([^\]]*)\]/.exec(text);
  return match !== null && match[1].trim().length === 0;
}

/** Index a capture's quests by bare id. */
export function indexQuests(quests: JsonRecord[]): Map<string, JsonRecord> {
  const byId = new Map<string, JsonRecord>();
  for (const quest of quests) {
    const id = bareId(quest._id);
    if (id) byId.set(id, quest);
  }
  return byId;
}

/** Primary templates own overlaps; earlier supplements own newly supplied ids. */
export function mergeStoryReferences(
  primary: JsonRecord[],
  supplements: readonly JsonRecord[][]
): JsonRecord[] {
  const merged = [...primary];
  const seen = new Set(indexQuests(primary).keys());
  for (const quests of supplements) {
    for (const quest of quests) {
      const id = bareId(quest._id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      merged.push(quest);
    }
  }
  return merged;
}

/**
 * Walk a chapter quest's ordered sub-quest references and collect their
 * objectives.
 *
 * Single source of the expansion for both candidate scoring and output
 * generation: when the two disagreed, a capture could score well and then emit
 * something else.
 */
export function expandChapterObjectives(
  chapterQuestId: string | undefined,
  byId: Map<string, JsonRecord>
): ChapterExpansion {
  const objectives: ExpandedObjective[] = [];
  let missingObjectiveTexts = 0;
  const referenced = chapterSubquestIds(chapterQuestId ? byId.get(chapterQuestId) : undefined);
  const resolved: string[] = [];

  for (const subId of referenced) {
    const subQuest = byId.get(subId);
    if (!subQuest) continue;
    resolved.push(subId);
    missingObjectiveTexts += collectSubquestObjectives(subId, subQuest, objectives);
  }

  return {
    objectives,
    missingObjectiveTexts,
    referencedSubquests: [...referenced],
    resolvedSubquests: resolved,
    exclusivePairs: exclusivePairs(resolved, byId),
  };
}

function chapterSubquestIds(chapterQuest: JsonRecord | undefined): Set<string> {
  const ids = new Set<string>();
  for (const condition of chapterQuest?.conditions?.AvailableForFinish ?? []) {
    if (condition?.conditionType !== 'Quest') continue;
    const id = conditionTargetId(condition.target);
    if (id) ids.add(id);
  }
  return ids;
}

function conditionTargetId(target: unknown): string | null {
  return bareId(Array.isArray(target) ? target[0] : target);
}

function collectSubquestObjectives(
  subId: string,
  subQuest: JsonRecord,
  objectives: ExpandedObjective[]
): number {
  // Hidden sub-quests never render objectives or locale text. They count as
  // resolved templates but do not create missing objectives.
  if (subQuest.notDisplayedQuest === true) return 0;

  let missing = 0;
  const localized: Record<string, string> = subQuest.localization?.en ?? {};
  for (const objective of subQuest.conditions?.AvailableForFinish ?? []) {
    const expanded = expandObjective(objective, subId, localized);
    if (expanded) objectives.push(expanded);
    else missing += 1;
  }
  return missing;
}

function expandObjective(
  objective: JsonRecord | null | undefined,
  subId: string,
  localized: Record<string, string>
): ExpandedObjective | undefined {
  // Conditions without a stable source ID or usable text count as unresolved.
  const id = objective?.id;
  if (!id) return undefined;
  const text = unwrapAnnotatedText((localized[id] ?? '').trim()).trim();
  if (!text || isUnresolvedAnnotation(text)) return undefined;

  const expanded: ExpandedObjective = { id, text, sourceQuestId: subId };
  const parentId = bareId(objective?.parentId);
  if (parentId) expanded.parentObjectiveId = parentId;
  // Gate objectives carry the real ending ID so consumers can identify the branch.
  const ending = ENDING_BY_GATE_QUEST.get(subId);
  if (ending) expanded.endingId = ending.id;
  return expanded;
}

function exclusivePairs(
  resolved: string[],
  byId: Map<string, JsonRecord>
): Array<[string, string]> {
  const resolvedSet = new Set(resolved);
  const pairs: Array<[string, string]> = [];
  const seenPair = new Set<string>();
  for (const subId of resolved) {
    for (const counterpart of exclusiveCounterparts(byId.get(subId))) {
      if (!resolvedSet.has(counterpart) || counterpart === subId) continue;
      const pair: [string, string] =
        subId < counterpart ? [subId, counterpart] : [counterpart, subId];
      const key = pair.join(':');
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      pairs.push(pair);
    }
  }
  pairs.sort((a, b) => byCodePoint(a[0], b[0]) || byCodePoint(a[1], b[1]));

  return pairs;
}

/** How much of the storyline a capture resolves. */
export function scoreReference(quests: JsonRecord[]): { chapters: number; texts: number } {
  const byId = indexQuests(quests);
  let chapters = 0;
  let texts = 0;
  for (const chapterQuestId of Object.values(CHAPTER_QUEST_ID)) {
    if (!byId.has(chapterQuestId)) continue;
    chapters += 1;
    texts += expandChapterObjectives(chapterQuestId, byId).objectives.length;
  }
  return { chapters, texts };
}
