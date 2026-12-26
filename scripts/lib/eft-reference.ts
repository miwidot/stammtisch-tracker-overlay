import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { loadJsonFile, type GameMode } from '../../src/lib/index.js';
import { normalizeTaskStatus } from '../../src/lib/task-unlocks.js';
import { canonicalQuestId } from './quest-definitions.js';

/** Condition types whose `value` is the objective count tarkov.dev exposes. */
const COUNTABLE_CONDITIONS = new Set([
  'CounterCreator',
  'FindItem',
  'HandoverItem',
  'LeaveItemAtLocation',
  'PlaceBeacon',
  'SellItemToTrader',
]);

interface EftCondition {
  id: string;
  conditionType?: string;
  value?: unknown;
  target?: unknown;
  status?: unknown;
}

interface EftQuest {
  _id: string;
  name?: string;
  conditions?: {
    AvailableForStart?: EftCondition[];
    AvailableForFinish?: EftCondition[];
  };
  rewards?: { Success?: Array<{ type?: string; value?: unknown }> };
  /**
   * Per-language localized strings. Keyed by language code (`en`, `ru`, ...).
   * Each value maps either `<questId> <suffix>` (name/description/messages) or a
   * bare `<conditionId>` (objective text) to its localized string. Only present
   * in the enriched ("rollinglatest.modified") reference variant.
   */
  localization?: Record<string, Record<string, string>>;
}

/** Hex object id, optionally wrapped as `[<id>]` or `[<id> name]` by the
 * enriched reference variant. */
const HEX_ID_KEY = /^[0-9a-f]{24}$/;

/** Normalized authoritative values for a single quest from the reference file. */
export interface EftTask {
  id: string;
  experience?: number;
  minPlayerLevel?: number;
  /** objective id -> required count */
  counts: Map<string, number>;
  /**
   * Task IDs named by `AvailableForStart` `Quest` conditions - the client's own
   * prerequisite targets. Accepted states live in `prerequisiteConditions`.
   *
   * Unlike `minPlayerLevel`, this is populated densely enough to adjudicate by
   * absence: an empty set means the client really has no quest prerequisite (it
   * gates the task some other way, typically `TraderLoyalty` or
   * `GlobalVariableValue`), not that the reference is silent. Patch 1.1.0.0
   * moved many chains onto those other condition types, so a wiki `previous`
   * entry is not evidence of a `Quest` condition.
   */
  prerequisites: Set<string>;
  /** Each Quest start condition is a separate AND gate. Missing statuses mean
   * the reference cannot adjudicate that condition's accepted quest states. */
  prerequisiteConditions?: Array<{ target?: string; statuses?: string[] }>;

  /** objective (condition) id -> canonical English objective text, when the
   * reference file carries a `localization.en` block. Empty otherwise. */
  descriptions: Map<string, string>;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * First finite number produced by `value` for items where `matches` is true.
 * Shared with eft-normalize, which extracts the same numeric quest fields from
 * the raw reference shape.
 */
export function firstNumber<T>(
  items: readonly T[] | undefined,
  matches: (item: T) => boolean,
  value: (item: T) => unknown
): number | undefined {
  if (!items) return undefined;
  for (const item of items) {
    if (!matches(item)) continue;
    const n = asNumber(value(item));
    if (n !== undefined) return n;
  }
  return undefined;
}

/**
 * Recursively collect quest-reference files (name matches `quest_list` /
 * `quest-list`, `.json`) under `dir`, including subdirectories so versioned
 * captures like `data/reference/<capture>/` are discovered.
 */
export function findQuestListFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...findQuestListFiles(full));
    } else if (
      entry.isFile() &&
      /quest[_-]list/i.test(entry.name) &&
      entry.name.endsWith('.json')
    ) {
      out.push(full);
    }
  }
  return out;
}

/** Locate the quest reference file under the reference directory. Prefers the most
 * recently captured reference: the capture timestamp in each file's envelope
 * (`request.timestamp`) is authoritative, with the filesystem mtime as a
 * deterministic fallback for files that lack one (e.g. after copying/editing,
 * where mtime reflects the copy time rather than the capture). The enriched
 * ("rollinglatest.modified") variant breaks ties since it additionally carries
 * `localization.en` objective text.
 * When `mode` is given, candidates whose capture URL identifies that mode are
 * preferred (still newest-first), so a directory holding captures for several
 * modes (e.g. `data/reference/<regular-or-pve-capture>/`) selects the capture matching the
 * requested mode instead of rejecting the directory. Candidates whose mode
 * cannot be detected stay in the pool. */
export function findReferenceFile(eftDir: string, mode?: GameMode): string {
  const candidates = findQuestListFiles(eftDir);
  if (candidates.length === 0) {
    throw new Error(`No quest reference file found in ${eftDir}`);
  }
  // Precompute the capture rank (envelope timestamp, else mtime) and the
  // enriched tie-break once: reading+parsing each multi-MB dump inside the
  // comparator would redo the work O(n log n) times.
  const ranked = candidates
    .map((file) => ({
      file,
      ts: captureTimestamp(file) ?? statSync(file).mtimeMs,
      enriched: file.includes('rollinglatest.modified') ? 1 : 0,
    }))
    .sort((a, b) => b.ts - a.ts || b.enriched - a.enriched)
    .map((entry) => entry.file);
  if (mode) {
    for (const candidate of ranked) {
      const candidateMode = modeFromReferenceFile(candidate);
      // An unparseable capture cannot be used for comparison, so skip it; a
      // valid capture with an inconclusive URL stays plausible (callers then
      // trust --mode).
      if (candidateMode === null || candidateMode === mode) {
        return candidate;
      }
    }
    // Every candidate provably belongs to another mode. Signal the miss
    // explicitly instead of returning a cross-mode capture (loadEftTasks
    // degrades this to null; direct callers get a clear error).
    throw new Error(
      `No ${mode} quest reference file found in ${eftDir}: every capture belongs to another mode.`
    );
  }
  return ranked[0];
}

interface ReferenceEnvelope {
  mode: GameMode | null | 'unusable';
  timestamp: number | null;
}

/** Parse a reference file's envelope once and cache it. Ranking and mode
 * selection both need the capture timestamp and the captured request URL, and
 * re-reading + re-parsing each multi-MB dump per helper is wasted work across
 * findReferenceFile and requireMatchingReferenceMode. */
const referenceEnvelopeCache = new Map<string, ReferenceEnvelope>();

function readReferenceEnvelope(file: string): ReferenceEnvelope {
  const cached = referenceEnvelopeCache.get(file);
  if (cached) return cached;
  let envelope: ReferenceEnvelope;
  try {
    const raw = loadJsonFile<{
      request?: { url?: string; timestamp?: string };
      source?: { mode?: unknown };
    }>(file);
    const ts = raw?.request?.timestamp;
    const ms = typeof ts === 'string' ? Date.parse(ts) : Number.NaN;
    envelope = {
      // Captures identify their mode by gateway URL; saved remote-session
      // snapshots (eft:remote) carry no request URL and record it in `source`.
      mode: modeFromRequestUrl(raw?.request?.url) ?? modeFromSessionMode(raw?.source?.mode),
      timestamp: Number.isNaN(ms) ? null : ms,
    };
  } catch {
    envelope = { mode: 'unusable', timestamp: null };
  }
  referenceEnvelopeCache.set(file, envelope);
  return envelope;
}

/** Infer the game mode from a reference file's captured request URL metadata.
 * Returns 'unusable' when the file cannot be parsed at all (so mode selection
 * can ignore malformed captures instead of treating them as unknown-mode), and
 * null when the file is valid but its capture URL is inconclusive. */
export function modeFromReferenceFile(file: string): GameMode | null | 'unusable' {
  return readReferenceEnvelope(file).mode;
}

/** The capture time from the reference envelope, or null when absent/parsing fails. */
export function captureTimestamp(file: string): number | null {
  return readReferenceEnvelope(file).timestamp;
}

/** Read the quest array out of the reference-file envelope.
 *
 * Two capture envelope shapes exist and both are in use:
 *   - older: `{ request, response: { decoded_response: { data: [...] } } }`
 *   - newer: `{ request, response: { body_response: { data: [...] } } }`
 *     (the capture tool moved the decoded payload under `body_response` and
 *     records the decode chain in `response.pipeline`)
 * A bare `{ data: [...] }` or a top-level array is also accepted so hand-made
 * extracts keep working.
 */
export function readQuestArray(file: string): EftQuest[] {
  const raw = loadJsonFile<{
    response?: { decoded_response?: { data?: unknown }; body_response?: { data?: unknown } };
    data?: unknown;
  } | null>(file);
  const response = raw?.response;
  const data =
    response?.decoded_response?.data ?? response?.body_response?.data ?? raw?.data ?? raw;
  if (!Array.isArray(data)) {
    throw new Error(`Unexpected quest reference shape in ${file}: expected an array of quests`);
  }
  return data as EftQuest[];
}

function objectiveCounts(conditions: EftCondition[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const condition of conditions) {
    if (!condition.conditionType || !COUNTABLE_CONDITIONS.has(condition.conditionType)) continue;
    const count = asNumber(condition.value);
    if (count !== undefined) counts.set(canonicalQuestId(condition.id), count);
  }
  return counts;
}

function prerequisiteStatuses(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const normalized = raw.map(normalizeTaskStatus);
  if (!normalized.every((status) => status !== undefined)) return undefined;
  return [...new Set(normalized)].sort();
}

function questPrerequisites(
  conditions: EftCondition[]
): Pick<EftTask, 'prerequisites' | 'prerequisiteConditions'> {
  const prerequisites = new Set<string>();
  const prerequisiteConditions: NonNullable<EftTask['prerequisiteConditions']> = [];
  for (const condition of conditions) {
    if (condition.conditionType !== 'Quest') continue;
    const target =
      typeof condition.target === 'string' && condition.target.length > 0
        ? canonicalQuestId(condition.target)
        : undefined;
    if (target !== undefined) prerequisites.add(target);
    prerequisiteConditions.push({ target, statuses: prerequisiteStatuses(condition.status) });
  }
  return { prerequisites, prerequisiteConditions };
}

function objectiveDescriptions(english: Record<string, string> | undefined): Map<string, string> {
  const descriptions = new Map<string, string>();
  for (const [key, value] of Object.entries(english ?? {})) {
    // Bare 24-hex keys carry objective text. Suffixed keys label the quest itself.
    if (HEX_ID_KEY.test(key) && typeof value === 'string') descriptions.set(key, value);
  }
  return descriptions;
}

/** Normalize quest templates into explicit gates, prerequisite IDs, rewards, and objective counts for comparison. */
export function parseEftTasks(quests: EftQuest[]): Map<string, EftTask> {
  const tasks = new Map<string, EftTask>();
  for (const quest of quests) {
    if (!quest?._id) continue;
    const id = canonicalQuestId(quest._id);
    const start = quest.conditions?.AvailableForStart ?? [];

    tasks.set(id, {
      id,
      experience: firstNumber(
        quest.rewards?.Success,
        (reward) => reward.type === 'Experience',
        (reward) => reward.value
      ),
      minPlayerLevel: firstNumber(
        start,
        (condition) => condition.conditionType === 'Level',
        (condition) => condition.value
      ),
      counts: objectiveCounts(quest.conditions?.AvailableForFinish ?? []),
      ...questPrerequisites(start),
      descriptions: objectiveDescriptions(quest.localization?.en),
    });
  }
  return tasks;
}

/**
 * Detect the reference file's mode and refuse a mismatch with the requested
 * mode: comparing a mode-specific reference against a different tarkov.dev
 * mode produces false discrepancies. Returns the detected mode (null when
 * undetectable, in which case the caller's `--mode` is trusted).
 */
export function requireMatchingReferenceMode(eftDir: string, mode: GameMode): GameMode | null {
  const refMode = detectReferenceMode(eftDir);
  if (refMode && refMode !== mode) {
    // The newest capture belongs to another mode. That is only an error when no
    // usable capture for the requested mode exists at all - findReferenceFile(
    // eftDir, mode) picks the newest matching capture (treating a candidate
    // whose mode cannot be detected as plausible, so callers then trust --mode),
    // and this guard mirrors that same plausibility rule.
    const hasMatching = findQuestListFiles(eftDir).some((f) => {
      const candidateMode = modeFromReferenceFile(f);
      // Mirror findReferenceFile: a valid capture whose mode cannot be detected
      // is plausible for any requested mode (callers then trust --mode); an
      // unparseable capture is not usable and never counts.
      return candidateMode === null || candidateMode === mode;
    });
    if (!hasMatching) {
      throw new Error(
        `No ${mode} reference file found in ${eftDir}: the newest capture is ${refMode}. ` +
          `Re-run with --mode ${refMode}, or supply a ${mode} reference file.`
      );
    }
  }
  return refMode;
}

/**
 * Convenience loader: find the quest reference file in `eftDir`, parse it, and
 * return the normalized task map. Returns null when no reference file is present
 * so callers can skip the cross-check cleanly instead of throwing.
 */
export function loadEftTasks(eftDir: string, mode?: GameMode): Map<string, EftTask> | null {
  let refFile: string;
  try {
    refFile = findReferenceFile(eftDir, mode);
  } catch {
    return null;
  }

  // The reference is an optional local-only input, so a present-but-unusable
  // file (broken symlink, truncated download, unexpected shape) must degrade to
  // "no reference" rather than aborting the whole maintenance run.
  try {
    return parseEftTasks(readQuestArray(refFile));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`Warning: ignoring unusable quest reference '${refFile}': ${reason}`);
    return null;
  }
}

/**
 * Infer the game mode from a reference file's captured request URL
 * (`gw-pve` / `gw-pvp-season` / `gw-pvp` gateway hosts). Null when the URL is
 * inconclusive.
 *
 * Order matters: the Seasonal Character gateway host is `gw-pvp-season`, which
 * also contains the substring `gw-pvp`. Testing `gw-pvp` first would silently
 * label every seasonal capture `regular` and make mode-scoped comparisons
 * adjudicate the wrong dataset.
 */
export function modeFromRequestUrl(url: string | undefined): GameMode | null {
  if (!url) return null;
  if (url.includes('gw-pve')) return 'pve';
  if (url.includes('gw-pvp-season')) return 'pvp-season';
  if (url.includes('gw-pvp')) return 'regular';
  return null;
}

/**
 * Map a game-session mode name (`pvp`, `pvp-season`, `pve`) to the tarkov.dev
 * mode. Remote-session snapshots record the session's mode instead of a
 * gateway URL; `pvp` is tarkov.dev's `regular`.
 */
export function modeFromSessionMode(mode: unknown): GameMode | null {
  if (mode === 'pvp' || mode === 'regular') return 'regular';
  if (mode === 'pvp-season' || mode === 'pve') return mode;
  return null;
}

/** Client version recorded by a capture (`App-Version` header) or snapshot. */
export function referenceAppVersion(file: string): string | null {
  try {
    const raw = loadJsonFile<{
      request?: { headers?: Record<string, unknown> };
      source?: { appVersion?: unknown };
    }>(file);
    const header = raw?.request?.headers?.['App-Version'];
    const version = typeof header === 'string' ? header : raw?.source?.appVersion;
    return typeof version === 'string' && version.length > 0 ? version : null;
  } catch {
    return null;
  }
}

/**
 * Detect which game mode a reference file represents from its request URL
 * metadata. Returns null when no reference file is present or the mode can't be
 * determined, so callers can decide how strict to be.
 */
export function detectReferenceMode(eftDir: string): GameMode | null {
  let refFile: string;
  try {
    refFile = findReferenceFile(eftDir);
  } catch {
    return null;
  }
  const mode = modeFromReferenceFile(refFile);
  return mode === 'unusable' ? null : mode;
}
