import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'path';
import { loadJsonFile, readFileBytes, readFileText } from '../../src/lib/file-loader.js';
import { referenceDirectory } from '../local-reference.js';
import { modeFromRequestUrl } from './eft-reference.js';
import {
  removeFileIfPresent,
  writeFileAtomicSync,
  writeFileExclusiveSync,
} from './atomic-write.js';
import { CHAPTER_QUEST_ID, scoreReference, type JsonRecord } from './story-objectives.js';

export const LOCK = 'scripts/story-reference.lock.json';

/** Provenance for the capture that produced the committed output. */
export interface BasicReferenceLock {
  file: string;
  sha256: string;
  bytes: number;
  clientVersion: string | null;
  gameMode: string | null;
  capturedAt: string | null;
  quests: number;
  chapterQuests: number;
  objectiveTexts: number;
}

interface ReferenceCoverage {
  quests: number;
  chapterQuests: number;
  objectiveTexts: number;
}

export interface ReferenceLock extends BasicReferenceLock {
  supplementalReferences?: BasicReferenceLock[];
  combinedCoverage?: ReferenceCoverage;
}

/**
 * Capture modes the committed storyline is allowed to come from.
 *
 * `eft-story-write.ts` stamps "The storyline is shared between PVP and PVE" onto
 * the generated addition, and consumers merge `storyChapters` for those modes.
 * `pvp-season` is a separate BSG character with independently divergent quest
 * data, so a seasonal capture must never become the shared storyline even when
 * an advanced Seasonal character would out-score every other capture on chapter
 * coverage.
 */
export const STORY_SHARED_MODES: readonly string[] = ['regular', 'pve'];

export function readLock(): ReferenceLock | null {
  let raw: string;
  try {
    raw = readFileSync(LOCK, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    // A raw SyntaxError here names no file and suggests no remedy, and the lock is
    // committed, so restoring it is usually a one-line fix.
    if (process.env.STORY_REFERENCE_UPDATE_LOCK === '1') {
      console.error(
        `warning: ${LOCK} is not valid JSON; re-pinning replaces it. Check the resulting lock diff.`
      );
      return null;
    }
    throw new Error(
      `${LOCK} is not valid JSON (${(error as Error).message}). Restore it from version control, ` +
        'or re-pin with STORY_REFERENCE_UPDATE_LOCK=1.'
    );
  }
  // Held to the same contract as a staged lock, so a truncated or hand-edited
  // committed lock fails here by name instead of as an opaque TypeError deeper in
  // loadReference.
  if (!isReferenceLock(parsed)) {
    // An explicit re-pin rewrites the lock, so refusing to run is what would make
    // the situation unrecoverable - and the error below names that as the remedy.
    // Treat the unusable lock as absent and let the update path replace it; the
    // result still lands as a reviewable lock diff.
    if (process.env.STORY_REFERENCE_UPDATE_LOCK === '1') {
      console.error(
        `warning: ${LOCK} is not a complete provenance record; re-pinning replaces it. ` +
          'Check the resulting lock diff.'
      );
      return null;
    }
    throw new Error(
      `${LOCK} is not a complete provenance record (needs file, 64-hex sha256, bytes, ` +
        'clientVersion, gameMode, capturedAt, quests, chapterQuests, objectiveTexts). Restore it ' +
        'from version control, or re-pin with STORY_REFERENCE_UPDATE_LOCK=1.'
    );
  }
  return parsed;
}

/** Portable, normalized project-relative provenance; it need not exist on this machine. */
export function isSafeReferencePath(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    file.startsWith('data/reference/') &&
    !isAbsolute(file) &&
    !win32.isAbsolute(file) &&
    !/[:\\\0]/.test(file) &&
    file.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

/** Every story read must stay physically inside the project's capture directory. */
export function canonicalReferenceSource(file: string): string {
  const project = realpathSync(process.cwd());
  const referenceDir = resolve(referenceDirectory());
  const selected = resolve(file);
  const within = (root: string, candidate: string): boolean => {
    const path = relative(root, candidate);
    return path.length > 0 && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  };
  const refused = (): never => {
    throw new Error(
      'story reference source must be a capture under the project data/reference/ directory'
    );
  };
  // Check lexical containment before resolving: an outside alias pointing into
  // the reference directory is still an outside source input, and must not become committed provenance.
  if (!within(referenceDir, selected)) refused();
  const reference = realpathSync(referenceDir);
  const source = realpathSync(selected);
  // Symlinked captures/directories must not escape the reference directory, nor may it
  // redirect outside the project. Canonicalize inside aliases to their real path.
  if (!within(project, reference) || !within(reference, source)) refused();
  const canonical = relative(project, source).split(sep).join('/');
  if (!isSafeReferencePath(canonical)) refused();
  return canonical;
}

/**
 * Parse a capture's bytes into its quest array plus the envelope provenance.
 *
 * The bytes are passed in rather than re-read so that the hash recorded in the
 * lock is taken over exactly the bytes that produced the quests (and so a 47 MB
 * capture is read once).
 */
export function parseReferenceEnvelope(
  file: string,
  bytes: Buffer
): {
  quests: JsonRecord[];
  request?: { url?: string; headers?: Record<string, string> };
  capturedAt?: string;
} {
  const raw = JSON.parse(bytes.toString('utf-8'));
  const node = raw?.response ?? raw;
  const decoded = node?.decoded_response ?? node?.body_response ?? node;
  const data = decoded?.data ?? decoded;
  if (!Array.isArray(data)) throw new Error(`unexpected quest reference shape in ${file}`);
  return {
    quests: data as JsonRecord[],
    request: raw?.request,
    capturedAt: raw?.request?.timestamp,
  };
}

/** Fingerprint a capture: content hash plus the provenance in its envelope. */
export function fingerprint(file: string): { lock: BasicReferenceLock; quests: JsonRecord[] } {
  const bytes = readFileBytes(file);
  const envelope = parseReferenceEnvelope(file, bytes);
  const { chapters, texts } = scoreReference(envelope.quests);
  return {
    quests: envelope.quests,
    lock: {
      file,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      clientVersion: envelope.request?.headers?.['App-Version'] ?? null,
      gameMode: modeFromRequestUrl(envelope.request?.url),
      capturedAt: envelope.capturedAt ?? null,
      quests: envelope.quests.length,
      chapterQuests: chapters,
      objectiveTexts: texts,
    },
  };
}

/**
 * Lock staged by the reference loader for the writer to bind to its output.
 *
 * Staged on every run, not only on an explicit re-pin: the writer replaces the
 * committed artifact, so it must be able to tie that write to a capture the
 * generator vouched for. On a normal run the staged lock is the committed one;
 * under `STORY_REFERENCE_UPDATE_LOCK=1` it is the newly selected capture.
 *
 * Held until {@link commitStoryReferenceLock} runs so a staged pin only lands
 * when generation actually produced the chapters it claims to describe.
 */
let pendingLock: ReferenceLock | undefined;

export function setPendingStoryReferenceLock(lock: ReferenceLock | undefined): void {
  pendingLock = lock;
}

/**
 * Sidecar carrying a staged provenance binding across the generate -> write process boundary.
 *
 * The generator only emits JSON on stdout; `eft-story-write.ts` is what persists
 * `src/additions/storyChapters.json5`. The lock's whole purpose is to record
 * which capture produced the *committed* data, so the writer refuses to replace
 * the artifact unless the sidecar is bound to the exact payload it is about to
 * write. The binding must not land until that write succeeds - otherwise a
 * failed redirect or a writer error leaves the lock describing an artifact that
 * was never updated. Lives under the gitignored data/ tree and is consumed and
 * removed by the writer after a successful promotion.
 */
/**
 * Path to the staged binding for one generated payload.
 *
 * Addressed by the payload's SHA-256, so overlapping `npm run eft:story` runs
 * cannot consume or overwrite each other's binding: a generation only ever
 * writes, promotes and removes the file naming its own payload. The binding is
 * still validated against the lock contract before it can be applied, and the
 * writer takes an exclusive lock around publication, so a payload-addressed file
 * that outlives its run is refused rather than applied to something else.
 */
export function pendingLockSidecar(outputSha256: string): string {
  return join('data', 'eft', `story-reference.lock.pending.${outputSha256}.json`);
}

/**
 * Attempts before giving up on a sidecar that keeps vanishing under us.
 *
 * Only another run promoting and removing its binding makes the path disappear
 * between the failed exclusive create and the read, so a few attempts cover the
 * interleaving without looping forever.
 */
const STAGE_ATTEMPTS = 3;

/** Object field order is immaterial, but supplemental captures must stay in order. */
function isSameBinding(content: string, staged: string): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(content), JSON.parse(staged));
  } catch {
    return false;
  }
}

/**
 * Read a sidecar, or undefined when another run removed it before the read.
 *
 * `ENOENT` here is not a failure to inspect a conflicting binding: the binding
 * this run collided with was promoted and consumed, so the path is free again.
 */
function readSidecarIfPresent(sidecar: string): string | undefined {
  try {
    return readFileText(sidecar);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Stage the binding exclusively once.
 *
 * Returns false when the sidecar vanished before the read, so the caller can
 * retry. Returns true when this run owns the binding, whether it created it now
 * or an identical one was already staged by another run of the same capture. A
 * readable sidecar recording a different capture is refused, not clobbered.
 */
function stageBindingOnce(sidecar: string, staged: string): boolean {
  if (writeFileExclusiveSync(sidecar, staged)) return true;
  const existing = readSidecarIfPresent(sidecar);
  if (existing === undefined) return false;
  if (isSameBinding(existing, staged)) return true;
  throw new Error(
    `refusing to replace the staged binding at ${sidecar}: it records a different capture for the ` +
      'same payload, so replacing it could promote the wrong pin. If another story run is active, ' +
      'let it finish; otherwise remove that file and re-run.'
  );
}

/**
 * Stage the binding, retrying when the sidecar disappears between the exclusive
 * create and the read.
 *
 * Another run can promote its binding and remove the sidecar in that window.
 * Treating the vanished file as a conflict would abort a run that has nothing to
 * conflict with, so the staging is retried instead; the attempt bound keeps a
 * pathological race from spinning forever.
 */
function stageBindingExclusively(sidecar: string, staged: string): void {
  for (let attempt = 0; attempt < STAGE_ATTEMPTS; attempt += 1) {
    if (stageBindingOnce(sidecar, staged)) return;
  }
  throw new Error(
    `could not stage the provenance binding at ${sidecar}: the file kept disappearing between the ` +
      'exclusive create and the read. Let any other story run finish and re-run.'
  );
}

/**
 * Stage a provenance binding for the writer to promote. No-op only when
 * the reference loader found no lock to stage.
 *
 * `outputSha256` binds the staged binding to the exact generated payload, so a
 * sidecar left behind by a run whose write never happened cannot later be
 * promoted alongside different data.
 */
export function commitStoryReferenceLock(outputSha256: string): void {
  if (!pendingLock) return;
  const sidecar = pendingLockSidecar(outputSha256);
  mkdirSync(dirname(sidecar), { recursive: true });
  // Two runs can produce byte-identical payloads - a normal run and a re-pin
  // whose capture changed only provenance, say - so they share a binding
  // address. Replacing the other run's binding would let its writer promote the
  // wrong capture and, in the re-pin case, silently confirm the old lock, so
  // staging is exclusive: an identical binding is left in place, and a binding
  // recording a different capture is refused rather than clobbered. A binding
  // left by a failed run must be removed (or completed) before re-staging.
  const binding = { lock: pendingLock, outputSha256 };
  const staged = JSON.stringify(binding, null, 2) + '\n';
  stageBindingExclusively(sidecar, staged);
  console.error(
    `staged provenance binding at ${sidecar}; ` +
      `${LOCK} updates once the story artifact is written`
  );
  pendingLock = undefined;
}

/**
 * Result of examining the sidecar.
 *
 * A `lock` is present exactly for the statuses that carry one, so the committed
 * lock can never be written from an absent value - the compiler rejects it
 * rather than serializing `undefined`.
 */
export type StagedLockInspection =
  | { status: 'none' }
  | { status: 'unusable' }
  | { status: 'non-shared' }
  | { status: 'ready'; lock: ReferenceLock }
  | { status: 'mismatched'; lock: ReferenceLock };

/**
 * Validate the complete provenance record before it can replace the committed lock.
 *
 * The sidecar lives in the gitignored data/ tree and can be truncated by an
 * interrupted run or hand-edited, so its shape is not guaranteed by having
 * parsed as JSON. Without this check a payload that omits `lock` would make
 * `JSON.stringify(undefined)` write the literal `undefined` over the committed
 * lock, corrupting the provenance record that every later run parses.
 *
 * Every field is required, not just the two the write dereferences: the lock's
 * purpose is to record byte size, client version, game mode, capture timestamp
 * and coverage counts, so promoting a partial record would silently drop the
 * evidence that makes the committed chapters auditable.
 */
function isBasicReferenceLock(value: unknown): value is BasicReferenceLock {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const lock = value as Partial<BasicReferenceLock>;
  const stringOrNull = (field: unknown): boolean => typeof field === 'string' || field === null;
  const count = (field: unknown): boolean =>
    typeof field === 'number' && Number.isSafeInteger(field) && field >= 0;
  return (
    isSafeReferencePath(lock.file) &&
    // A digest, not merely a non-empty string: a hand-edited `"sha256": "x"` must
    // not be able to replace the committed provenance record.
    typeof lock.sha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(lock.sha256) &&
    [lock.clientVersion, lock.gameMode, lock.capturedAt].every(stringOrNull) &&
    [lock.bytes, lock.quests, lock.chapterQuests, lock.objectiveTexts].every(count)
  );
}

function isReferenceCoverage(value: unknown): value is ReferenceCoverage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const coverage = value as Partial<ReferenceCoverage>;
  return (
    Object.keys(coverage).length === 3 &&
    [coverage.quests, coverage.chapterQuests, coverage.objectiveTexts].every(
      (count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
    ) &&
    coverage.chapterQuests! <= coverage.quests! &&
    coverage.chapterQuests! <= Object.keys(CHAPTER_QUEST_ID).length
  );
}

/** Supplements are basic pins, never recursively nested provenance manifests. */
function isReferenceLock(value: unknown): value is ReferenceLock {
  if (!isBasicReferenceLock(value)) return false;
  const lock = value as ReferenceLock;
  return (
    (!Object.hasOwn(lock, 'supplementalReferences') ||
      (Array.isArray(lock.supplementalReferences) &&
        lock.supplementalReferences.every(
          (supplement) =>
            isBasicReferenceLock(supplement) &&
            !Object.hasOwn(supplement, 'supplementalReferences') &&
            !Object.hasOwn(supplement, 'combinedCoverage') &&
            supplement.gameMode !== null &&
            STORY_SHARED_MODES.includes(supplement.gameMode)
        ))) &&
    (!Object.hasOwn(lock, 'combinedCoverage') || isReferenceCoverage(lock.combinedCoverage)) &&
    (!Object.hasOwn(lock, 'supplementalReferences') || Object.hasOwn(lock, 'combinedCoverage'))
  );
}

export function assertMatchingReference(
  current: BasicReferenceLock,
  pinned: BasicReferenceLock
): void {
  if (current.sha256 !== pinned.sha256) {
    throw new Error(
      `story reference does not match ${LOCK}\n` +
        `  pinned:   ${pinned.file} sha256=${pinned.sha256}\n` +
        `  selected: ${current.file} sha256=${current.sha256}\n` +
        'Re-verify the capture, then re-pin with STORY_REFERENCE_UPDATE_LOCK=1.'
    );
  }
  for (const key of Object.keys(current) as Array<keyof BasicReferenceLock>) {
    if (key !== 'file' && current[key] !== pinned[key]) {
      throw new Error(
        `story reference provenance mismatch for ${key} in ${LOCK}; re-pin with STORY_REFERENCE_UPDATE_LOCK=1.`
      );
    }
  }
}

export function assertSharedMode(lock: BasicReferenceLock): void {
  if (lock.gameMode !== null && STORY_SHARED_MODES.includes(lock.gameMode)) return;
  throw new Error(
    `story reference ${lock.file} reports game mode '${lock.gameMode ?? 'unknown'}'; the ` +
      `committed storyline is shared between ${STORY_SHARED_MODES.join(' and ')} only. Pin a ` +
      'capture whose request URL identifies it as one of those modes.'
  );
}

function canPublishPin(lock: ReferenceLock): boolean {
  // A legacy pin can be confirmed, but never replaced by a new non-shared pin.
  if (lock.gameMode !== null && STORY_SHARED_MODES.includes(lock.gameMode)) return true;
  return isDeepStrictEqual(readLock(), lock);
}

/**
 * Read and validate the staged sidecar without modifying anything on disk.
 *
 * Side-effect free so the writer can decide whether a re-pin will be refused
 * *before* it replaces the committed artifact, while the sidecar is still
 * available for {@link promoteStoryReferenceLock} to consume afterwards.
 *
 * Passing `outputSha256` asserts "this is the payload I am about to commit":
 * the sidecar addressed by that hash must exist and carry a complete lock bound
 * to it. A sidecar addressed by a payload hash but carrying a different binding
 * is refused rather than trusted.
 */
export function inspectStagedReferenceLock(outputSha256: string): StagedLockInspection {
  const sidecar = pendingLockSidecar(outputSha256);
  if (!existsSync(sidecar)) return { status: 'none' };

  let parsed: unknown;
  try {
    parsed = loadJsonFile(sidecar);
  } catch {
    return { status: 'unusable' };
  }
  if (typeof parsed !== 'object' || parsed === null) return { status: 'unusable' };

  const staged = parsed as { lock?: unknown; outputSha256?: unknown };
  const stagedOutput = staged.outputSha256 ?? null;
  if (stagedOutput !== null && typeof stagedOutput !== 'string') return { status: 'unusable' };
  if (!isReferenceLock(staged.lock)) return { status: 'unusable' };

  if (stagedOutput !== outputSha256) {
    return { status: 'mismatched', lock: staged.lock };
  }
  if (!canPublishPin(staged.lock)) return { status: 'non-shared' };
  return { status: 'ready', lock: staged.lock };
}

/**
 * Promote a staged re-pin to the committed lock. Returns true when one was
 * applied.
 *
 * Called by `eft-story-write.ts` after it has written
 * `src/additions/storyChapters.json5`, so the lock and the artifact it describes
 * move together. When `outputSha256` is supplied it must match what the
 * generator staged; a mismatch means the sidecar belongs to a different
 * generation, so it is refused without destroying it (the sidecar may belong to
 * a concurrent run). An unusable sidecar is discarded, leaving the committed
 * lock untouched.
 */
export function promoteStoryReferenceLock(outputSha256: string): boolean {
  const staged = inspectStagedReferenceLock(outputSha256);
  if (staged.status === 'none') return false;
  const sidecar = pendingLockSidecar(outputSha256);

  if (staged.status !== 'ready') {
    const reason =
      staged.status === 'unusable'
        ? 'it is not a complete provenance record'
        : staged.status === 'non-shared'
          ? 'it is not a shared story mode'
          : 'it is not bound to the artifact just written';
    // A mismatched sidecar is left in place: it may describe a payload whose run
    // has not finished, or a hand-copied file a human is mid-way through fixing.
    // Only a sidecar that cannot be a staged lock at all is removed.
    if (staged.status === 'unusable') removeFileIfPresent(sidecar);
    console.error(
      `warning: refused the staged binding at ${sidecar}; ${reason}, so ${LOCK} ` +
        'was left unchanged. Re-run the generator to stage a binding for the data being written.'
    );
    return false;
  }

  const { lock } = staged;
  const serialized = `${JSON.stringify(lock, null, 2)}\n`;
  let changed = true;
  try {
    changed = readFileSync(LOCK, 'utf-8') !== serialized;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  writeFileAtomicSync(LOCK, serialized);
  // The lock write is the commit point. Removing the consumed sidecar afterwards
  // is best-effort: letting an EPERM/EBUSY here throw would unwind the caller and
  // roll the artifact back while the lock stayed advanced, breaking exactly the
  // pairing this function exists to keep. A leftover sidecar is harmless - the
  // next run refuses to promote one that is not bound to its own output - so it is
  // reported rather than escalated.
  // The path is payload-addressed, so removing it can only affect a run that
  // staged a binding for these exact bytes; the exclusive write lock means no
  // other promotion is in flight either.
  try {
    removeFileIfPresent(sidecar);
  } catch (error) {
    console.error(
      `warning: ${LOCK} was updated but the consumed sidecar at ${sidecar} could ` +
        `not be removed (${(error as Error).message}). Delete it manually; it will not be ` +
        're-applied to a different generation.'
    );
  }
  console.error(
    changed
      ? `re-pinned ${LOCK} -> ${lock.file} (sha256=${lock.sha256.slice(0, 12)}…)`
      : `confirmed ${LOCK} -> ${lock.file} (unchanged: already pinned to this capture)`
  );
  return true;
}
