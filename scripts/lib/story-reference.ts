import { existsSync, readdirSync, realpathSync, statSync } from 'fs';
import { join } from 'path';
import { readFileBytes } from '../../src/lib/file-loader.js';
import { referenceDirectory } from '../local-reference.js';
import { modeFromRequestUrl } from './eft-reference.js';
import {
  LOCK,
  STORY_SHARED_MODES,
  assertMatchingReference,
  assertSharedMode,
  canonicalReferenceSource,
  fingerprint,
  isSafeReferencePath,
  parseReferenceEnvelope,
  readLock,
  setPendingStoryReferenceLock,
  type BasicReferenceLock,
  type ReferenceLock,
} from './story-lock.js';
import {
  CHAPTER_QUEST_ID,
  byCodePoint,
  mergeStoryReferences,
  scoreReference,
  type JsonRecord,
} from './story-objectives.js';

/**
 * Quest-capture files under data/reference/, enriched variants first.
 *
 * Directory entries are sorted before walking: `readdirSync` order is
 * filesystem-dependent, so relying on it would make discovery - and therefore
 * the fallback candidate ranking - vary between machines.
 */
export function storyReferenceCandidates(root = referenceDirectory()): string[] {
  const found: string[] = [];
  const visited = new Set<string>();
  const walk = (dir: string): void => {
    let names: string[];
    try {
      // Directory symlinks can point to ancestors or repeated aliases. Visit
      // each physical directory once, keeping discovery bounded and deterministic.
      const directory = realpathSync(dir);
      if (visited.has(directory)) return;
      visited.add(directory);
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of [...names].sort()) {
      const full = join(dir, name);
      let stats;
      try {
        stats = statSync(full);
      } catch {
        continue;
      }
      if (stats.isDirectory()) walk(full);
      else if (stats.isFile() && /quest[_-]list/i.test(name) && name.endsWith('.json'))
        found.push(full);
    }
  };
  walk(root);
  // Enriched captures carry the localization.en block that supplies objective
  // text, so prefer them; ties fall back to the sorted discovery order.
  return found.sort(
    (a, b) =>
      (a.includes('rollinglatest.modified') ? 0 : 1) -
        (b.includes('rollinglatest.modified') ? 0 : 1) || byCodePoint(a, b)
  );
}

/**
 * Rank capture candidates for a lock refresh.
 *
 * Story chapters are not served like ordinary quests: the client returns a
 * chapter's sub-quest templates only once the player has reached them, so the
 * *newest* capture is not automatically the most useful one here - a fresh
 * capture from an early character resolves far fewer sub-quests than an older
 * capture from an advanced one. Selecting by "newest" (what `findReferenceFile`
 * does for the numeric `eft:*` tools) would silently shrink the storyline.
 *
 * Candidates are therefore ranked by how much of the storyline each can resolve:
 * chapter quests present first, then objective texts, then file path so equal
 * scores resolve to one deterministic winner instead of discovery order.
 *
 * Captures from modes outside {@link STORY_SHARED_MODES} are dropped before
 * ranking, so seasonal coverage cannot win the auto-selection.
 */
export function rankStoryReferences(
  candidates: string[]
): Array<{ file: string; chapters: number; texts: number; gameMode: string | null }> {
  const scored: Array<{ file: string; chapters: number; texts: number; gameMode: string | null }> =
    [];
  for (const file of candidates) {
    try {
      const envelope = parseReferenceEnvelope(file, readFileBytes(file));
      const gameMode = modeFromRequestUrl(envelope.request?.url);
      // Unknown mode is dropped as well: a capture whose request URL does not
      // identify it cannot be shown to belong to the shared storyline's modes.
      if (gameMode === null || !STORY_SHARED_MODES.includes(gameMode)) continue;
      scored.push({ file, gameMode, ...scoreReference(envelope.quests) });
    } catch {
      continue; // unreadable or wrong-shaped capture
    }
  }
  return scored.sort(
    (a, b) => b.chapters - a.chapters || b.texts - a.texts || byCodePoint(a.file, b.file)
  );
}

function readSupplementManifest(updating: boolean): string[] | undefined {
  const input = process.env.STORY_REFERENCE_SUPPLEMENTS;
  if (input === undefined) return undefined;
  if (!updating) {
    throw new Error('STORY_REFERENCE_SUPPLEMENTS requires STORY_REFERENCE_UPDATE_LOCK=1.');
  }
  const invalid = 'STORY_REFERENCE_SUPPLEMENTS must be a JSON array of project-relative files.';
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new Error(invalid);
  }
  if (!Array.isArray(parsed) || !parsed.every(isSafeReferencePath)) throw new Error(invalid);
  return parsed;
}

function bestReferenceCandidate(): string {
  const candidates = new Set<string>();
  for (const candidate of storyReferenceCandidates()) {
    try {
      candidates.add(canonicalReferenceSource(candidate));
    } catch {
      // Unavailable captures and escaped aliases must not be read or ranked.
    }
  }
  const best = rankStoryReferences([...candidates]).find(
    (candidate) => candidate.chapters > 0 && candidate.texts > 0
  );
  if (!best) {
    throw new Error(
      'No usable story reference found in the local reference directory. Place a quest capture there, or set ' +
        'STORY_REFERENCE to one.'
    );
  }
  return best.file;
}

function selectPrimaryReference(
  explicit: string | undefined,
  lock: ReferenceLock | null,
  updating: boolean
): string {
  if (explicit) {
    if (!lock && !updating) {
      throw new Error(
        `no ${LOCK} to pin the story reference; re-pin with STORY_REFERENCE_UPDATE_LOCK=1.`
      );
    }
    return explicit;
  }
  if (lock && !updating) {
    if (!existsSync(lock.file)) {
      throw new Error(
        `pinned story reference is missing: ${lock.file} (${LOCK}). Restore that capture, ` +
          'or point STORY_REFERENCE at a copy of it, or re-pin with ' +
          'STORY_REFERENCE_UPDATE_LOCK=1.'
      );
    }
    return lock.file;
  }

  const best = bestReferenceCandidate();
  if (!updating) {
    throw new Error(
      `no ${LOCK} to pin the story reference. Regenerating without a pin cannot be reviewed; ` +
        `re-pin with STORY_REFERENCE_UPDATE_LOCK=1 (best candidate: ${best}).`
    );
  }
  return best;
}

function loadPrimaryReference(
  explicit: string | undefined,
  lock: ReferenceLock | null,
  updating: boolean
): ReturnType<typeof fingerprint> {
  const file = canonicalReferenceSource(selectPrimaryReference(explicit, lock, updating));
  const primary = fingerprint(file);
  const current = primary.lock;
  if (current.chapterQuests === 0 || current.objectiveTexts === 0) {
    throw new Error(`story reference ${file} resolves no chapter quests or objective texts`);
  }
  // A new pin must come from a shared mode. Keep verifying existing pins
  // against their exact capture and provenance even if shared modes change.
  if (updating) assertSharedMode(current);
  else if (lock) {
    // The hash is the identity; STORY_REFERENCE may relocate the primary bytes.
    assertMatchingReference(current, lock);
    if (current.file !== lock.file) {
      console.error(`note: reading the pinned capture from ${current.file} (lock: ${lock.file})`);
    }
  }
  return primary;
}

function loadSupplements(
  files: string[],
  pinned: BasicReferenceLock[] | undefined
): { locks: BasicReferenceLock[]; quests: JsonRecord[][] } {
  const locks: BasicReferenceLock[] = [];
  const quests: JsonRecord[][] = [];
  for (const [index, selected] of files.entries()) {
    if (!existsSync(selected)) {
      throw new Error(`pinned supplemental story reference is missing: ${selected}`);
    }
    const source = canonicalReferenceSource(selected);
    const supplement = fingerprint(source);
    assertSharedMode(supplement.lock);
    const pin = pinned?.[index];
    if (pin) assertMatchingReference(supplement.lock, pin);
    locks.push(pin ?? supplement.lock);
    quests.push(supplement.quests);
  }
  return { locks, quests };
}

type ReferenceCoverage = NonNullable<ReferenceLock['combinedCoverage']>;

function assertCombinedCoverage(actual: ReferenceCoverage, pinned: ReferenceCoverage): void {
  for (const key of Object.keys(actual) as Array<keyof ReferenceCoverage>) {
    if (actual[key] !== pinned[key]) {
      throw new Error(
        `story reference combinedCoverage mismatch for ${key} in ${LOCK}; re-pin with STORY_REFERENCE_UPDATE_LOCK=1.`
      );
    }
  }
}

function reportProvenance(
  current: BasicReferenceLock,
  pending: ReferenceLock | undefined,
  updating: boolean
): void {
  const timing = 'writes after generation succeeds';
  if (updating) {
    console.error(
      `staged re-pin of ${LOCK} -> ${current.file} (sha256=${current.sha256.slice(0, 12)}…); ${timing}`
    );
  } else if (pending) {
    console.error(`staged provenance binding for ${LOCK} -> ${pending.file}; ${timing}`);
  } else {
    console.error('warning: no lock available to stage a provenance binding');
  }
  console.error(
    `story reference: ${current.file} ` +
      `(${current.clientVersion ?? 'unknown client'}, ${current.gameMode ?? 'unknown mode'}, ` +
      `captured ${current.capturedAt ?? 'unknown'}; ` +
      `${current.chapterQuests}/${Object.keys(CHAPTER_QUEST_ID).length} chapter quests, ` +
      `${current.objectiveTexts} objective texts)`
  );
}

function prepareBinding(
  pin: ReferenceLock | undefined,
  combinedCoverage: ReferenceCoverage,
  supplementalReferences: BasicReferenceLock[] | undefined,
  hasPinnedCoverage: boolean
): ReferenceLock | undefined {
  if (!pin || (supplementalReferences === undefined && !hasPinnedCoverage)) return pin;
  return {
    ...pin,
    ...(supplementalReferences !== undefined ? { supplementalReferences } : {}),
    combinedCoverage,
  };
}

/**
 * Load the pinned quest reference.
 *
 * Selection is explicit rather than heuristic, so that regenerating on a
 * workstation whose reference directory has since grown cannot quietly rewrite committed
 * objectives:
 * - by default the lock's capture is used and its SHA-256 must still match.
 * - `STORY_REFERENCE=<file>` reads the pinned capture from another path (a moved
 *   or renamed copy). The hash must still match the lock, so this cannot swap in
 *   a different capture - it only relaxes the path.
 * - `STORY_REFERENCE_UPDATE_LOCK=1` is the only mode that accepts a different
 *   capture: it ranks candidates (or takes `STORY_REFERENCE`) and rewrites the
 *   lock, so a source switch always lands as a reviewable diff.
 */
export function loadReference(): JsonRecord[] {
  setPendingStoryReferenceLock(undefined);
  const explicit = process.env.STORY_REFERENCE;
  const updating = process.env.STORY_REFERENCE_UPDATE_LOCK === '1';
  const supplementFiles = readSupplementManifest(updating);
  const lock = readLock();
  const primary = loadPrimaryReference(explicit, lock, updating);

  // Re-pinning the primary alone must keep the existing supplement fingerprints.
  const pins = lock?.supplementalReferences;
  const selected = supplementFiles ?? pins?.map((pin) => pin.file);
  const supplements = loadSupplements(
    selected ?? [],
    supplementFiles === undefined ? pins : undefined
  );
  const merged = mergeStoryReferences(primary.quests, supplements.quests);
  const { chapters, texts } = scoreReference(merged);
  const combinedCoverage = {
    quests: merged.length,
    chapterQuests: chapters,
    objectiveTexts: texts,
  };
  if (lock?.combinedCoverage && !updating) {
    assertCombinedCoverage(combinedCoverage, lock.combinedCoverage);
  }

  // The generator commits this binding only after the exact output passes
  // validation. The writer requires the resulting sidecar before publication.
  const pending = prepareBinding(
    updating ? primary.lock : (lock ?? undefined),
    combinedCoverage,
    selected === undefined ? undefined : supplements.locks,
    lock?.combinedCoverage !== undefined
  );
  setPendingStoryReferenceLock(pending);
  reportProvenance(primary.lock, pending, updating);
  return merged;
}
