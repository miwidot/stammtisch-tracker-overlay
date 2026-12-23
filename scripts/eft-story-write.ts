#!/usr/bin/env tsx
/**
 * Assemble src/additions/storyChapters.json5 from the deterministic EFT story
 * generation. Reads the generator's JSON (default data/eft/story-final.json, or
 * argv[2]), validates it against story-chapter.schema.json, and writes JSON5
 * with comment headers, chapters ordered by `order`.
 *
 * Run via: npm run eft:story  (or: tsx scripts/eft-story-write.ts <input.json>)
 *
 * The input must come from a generator run that staged its provenance binding:
 * replacing the artifact requires a sidecar bound to the input's exact bytes, so
 * a hand-edited or unrelated payload cannot be published under the committed
 * lock. `npm run eft:story` runs the generator and this writer in sequence and
 * satisfies that contract.
 */

import { createHash } from 'crypto';
import {
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { basename, dirname, join } from 'path';
import JSON5 from 'json5';
import Ajv from 'ajv';
import { isDirectExecution } from '../src/lib/index.js';
import { assertStoryObjectiveParents } from '../src/lib/story-objective-parents.js';
import { writeFileAtomicSync } from './lib/atomic-write.js';
import {
  inspectStagedReferenceLock,
  LOCK,
  pendingLockSidecar,
  promoteStoryReferenceLock,
} from './lib/story-lock.js';

const HEADER =
  '  // Story chapters (Edge of Darkness storyline) - not present in the tarkov.dev API.\n' +
  '  //\n' +
  '  // Source: local quest reference (structure and stable ids) cross-referenced with the\n' +
  '  // EFT wiki (objective text + optional/required flags). Chapters are the storyline\n' +
  '  // narrator-trader quests; objectives are the ordered sub-quest references. Optional\n' +
  '  // flags come from the wiki or evidence-backed optionality corrections keyed by stable\n' +
  '  // objective id. Narrative ordering,\n' +
  '  // stage unlocks and chapter metadata are curated (scripts/story-chapter-meta.json).\n' +
  '  // Each objective uses its stable source id, with sourceQuestId linking to its sub-quest.\n' +
  '  // Optional parentObjectiveId links come from raw parentId, for layout only;\n' +
  '  // multiple optionals may share a main step and keep independent completion.\n' +
  '  // Every chapter is derived from the reference, so no objective carries a\n' +
  '  // fabricated id; endingId and the chapter-level `endings` list use the real\n' +
  '  // client/ending_list ids.\n' +
  '  //\n' +
  '  // `referenceCoverage` reports how much of each chapter the locked references resolve. The\n' +
  '  // client only returns a story sub-quest template once the player has reached it,\n' +
  '  // so `partial: true` means these objectives are what the capture could see, not a\n' +
  '  // complete chapter - a missing objective is not evidence that none exists. For the\n' +
  '  // same reason an ending can appear in `endings` with objectiveCount 0: the branch\n' +
  '  // is real (the chapter quest references its gate sub-quest) but the references hold\n' +
  '  // no objective-level evidence for it.\n' +
  '  //\n' +
  '  // `mutuallyExclusiveQuestPairs` contains unordered pairs of resolved chapter\n' +
  '  // sub-quest ids that cannot both be completed, derived from fail-on-start/complete\n' +
  '  // and fail-only start conditions. Each pair is emitted once in id order. Partial\n' +
  '  // progress on both quests is allowed: these are NOT objective exclusions. Cascade\n' +
  '  // failure and counterparts outside the resolved chapter sub-quests are excluded.\n' +
  '  //\n' +
  '  // Regenerate with `npm run eft:story`; the primary and supplemental captures are pinned by\n' +
  '  // scripts/story-reference.lock.json.\n' +
  '  // The storyline is shared between PVP and PVE.\n' +
  '  //\n' +
  '  // Objectives can carry task-style marker data (maps, zones, possibleLocations,\n' +
  '  // requiredKeys, item/items/markerItem/questItem, count, foundInRaid) for map\n' +
  '  // rendering; see docs/MASTER_SAMPLES.md.\n';

type StoryChapterMap = Record<string, Record<string, any>>;

/** Render the storyChapters JSON5 source file content (comment headers included). */
export function renderStoryChaptersJson5(data: StoryChapterMap): string {
  const ids = Object.keys(data).sort((a, b) => data[a].order - data[b].order);

  let out = '{\n';
  out += HEADER;

  for (const id of ids) {
    const chapter = data[id];
    const body = JSON5.stringify(chapter, { space: 4, quote: "'" })
      .split('\n')
      .map((line, i) => (i === 0 ? line : `  ${line}`))
      .join('\n');
    out += `\n  // ${chapter.name}\n`;
    out += `  // Source: ${chapter.wikiLink}\n`;
    out += `  ${JSON5.stringify(id, { quote: "'" })}: ${body},\n`;
  }
  out += '}\n';
  return out;
}

const WRITE_LOCK = join('data', 'eft', 'story-write.lock');
const ARTIFACT = join('src', 'additions', 'storyChapters.json5');

/**
 * A refusal the writer reports by name so publication can unwind and release the
 * write lock before the process exits. `process.exit()` skips `finally` blocks,
 * so a refusal raised inside {@link publishStory} must not exit directly or it
 * would leave a stale lock that blocks every later run.
 */
class PublicationRefused extends Error {}

/** Publication happened, but neither promotion nor rollback was confirmed. */
class RecoveryRequired extends AggregateError {
  constructor(promotion: unknown, rollback: unknown, snapshot: string | null) {
    super(
      [promotion, rollback],
      `error: story publication requires verified recovery; promotion failed: ${promotion}; ` +
        `rollback was not confirmed: ${rollback}. Retaining ${WRITE_LOCK}` +
        (snapshot ? ` and ${snapshot}` : ' (no previous artifact)') +
        '. Follow docs/STORY_PUBLICATION_RECOVERY.md before another run.'
    );
    this.name = 'RecoveryRequired';
  }
}

interface WriteLock {
  fd: number;
  reconciled: boolean;
}

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function fileSha256(file: string): string | null {
  try {
    return sha256(readFileSync(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Serialize artifact publication across runs.
 *
 * Two writers publishing concurrently can interleave in a way the pre-write
 * binding check cannot detect: each one's rollback can land after the other
 * published, leaving one run's artifact beside the other's lock. An exclusive
 * lock file makes publication one at a time. A crashed run leaves the file
 * behind, so the refusal names the remedy rather than waiting or guessing.
 */
function acquireWriteLock(): WriteLock {
  mkdirSync(dirname(WRITE_LOCK), { recursive: true });
  let fd: number;
  try {
    fd = openSync(WRITE_LOCK, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new PublicationRefused(
        `error: ${WRITE_LOCK} exists, so another story run appears to be publishing. ` +
          'A stopped run may require recovery. Follow docs/STORY_PUBLICATION_RECOVERY.md; ' +
          'do not delete the lock until the artifact and provenance pin are verified.'
      );
    }
    throw error;
  }
  try {
    // Keep the numeric PID on the first line for existing diagnostics. Recovery
    // metadata is appended to this same fd before replacement, never allocated
    // after a failure (in particular, after ENOSPC).
    writeFileSync(fd, `${process.pid}\n`);
  } catch (error) {
    closeSync(fd);
    rmSync(WRITE_LOCK, { force: true });
    throw error;
  }
  return { fd, reconciled: true };
}

function loadAndValidateStoryInput() {
  const input = process.argv[2] || 'data/eft/story-final.json';
  const raw = readFileSync(input, 'utf8');
  const data: StoryChapterMap = JSON.parse(raw);

  // Validate against the story-chapter schema before writing.
  const schema = JSON.parse(
    readFileSync(join('src', 'schemas', 'story-chapter.schema.json'), 'utf8')
  );
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
  if (!validate(data)) {
    const details = (validate.errors ?? [])
      .slice(0, 20)
      .map((error) => `  ${error.instancePath} ${error.message}`)
      .join('\n');
    throw new PublicationRefused(`story-chapter schema validation failed:\n${details}`);
  }

  try {
    assertStoryObjectiveParents(data);
  } catch (error) {
    throw new PublicationRefused((error as Error).message);
  }
  return {
    out: renderStoryChaptersJson5(data),
    inputSha256: sha256(raw),
    chapters: Object.keys(data).length,
  };
}

// Only the generator can bind the input bytes to the capture it read. Refuse
// an absent or unusable binding before replacing the artifact.
function assertStagedProvenance(inputSha256: string): void {
  const staged = inspectStagedReferenceLock(inputSha256);
  if (staged.status !== 'ready') {
    const reason = {
      none: `no provenance binding has been staged at ${pendingLockSidecar(inputSha256)}`,
      mismatched: 'the staged binding was generated for a different payload',
      'non-shared': 'a new pin must use a shared story mode',
      unusable: 'the staged binding could not be read as a complete lock',
    }[staged.status];
    throw new PublicationRefused(
      `error: refusing to write ${ARTIFACT}; ${reason}, so ${LOCK} could not be shown to ` +
        'describe this artifact. Run `npm run eft:story` so the generator stages a binding ' +
        'for the payload it emits.'
    );
  }
}

function discardSnapshot(rollbackDir: string): void {
  try {
    rmSync(rollbackDir, { recursive: true, force: true });
  } catch (error) {
    console.error(`warning: could not remove rollback snapshot directory ${rollbackDir}: ${error}`);
  }
}

function prepareRollbackSnapshot(rollbackDir: string): string | null {
  try {
    if (!statSync(ARTIFACT).isFile()) {
      throw new Error(`${ARTIFACT} exists but is not a regular file`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }

  // A sibling hard link keeps the destination readable until atomic replacement
  // and lets us rename it back even after ENOSPC. Any link failure (including
  // ENOENT after a successful stat) must abort publication.
  const snapshot = join(rollbackDir, 'previous');
  linkSync(ARTIFACT, snapshot);
  return snapshot;
}

interface RecoveryMetadata {
  snapshot: string | null;
  previousPinSha256: string | null;
  previousArtifactSha256: string | null;
}

function recordRecoveryMetadata(
  fd: number,
  snapshot: string | null,
  out: string
): RecoveryMetadata {
  const previousPinSha256 = fileSha256(LOCK);
  const previousArtifactSha256 = snapshot ? sha256(readFileSync(snapshot)) : null;
  // Only project-relative paths and hashes. Append to the PID before replacing
  // anything so recovery never depends on allocating space after a failure.
  const metadata = {
    version: 1,
    artifact: ARTIFACT,
    snapshot,
    artifactSha256: sha256(out),
    previousArtifactSha256,
    previousPinSha256,
  };
  writeFileSync(fd, `${JSON.stringify(metadata)}\n`);
  return metadata;
}

function assertArtifactOwnership(out: string): void {
  try {
    if (readFileSync(ARTIFACT, 'utf8') !== out) {
      throw new Error(`${ARTIFACT} contains foreign bytes; leaving it in place`);
    }
  } catch (error) {
    // A missing destination can safely be restored.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function restoreArtifact(recovery: RecoveryMetadata, out: string): void {
  if (fileSha256(LOCK) !== recovery.previousPinSha256) {
    throw new Error(`${LOCK} no longer matches the previous pin; leaving the artifact in place`);
  }
  assertArtifactOwnership(out);
  const { snapshot, previousArtifactSha256 } = recovery;
  if (!snapshot) {
    rmSync(ARTIFACT, { force: true });
    return;
  }
  if (fileSha256(snapshot) !== previousArtifactSha256) {
    throw new Error(`${snapshot} no longer matches the previous artifact; leaving it in place`);
  }
  renameSync(snapshot, ARTIFACT);
}

function rollback(
  writeLock: WriteLock,
  recovery: RecoveryMetadata,
  out: string,
  promotion: unknown
): void {
  try {
    restoreArtifact(recovery, out);
    writeLock.reconciled = true;
  } catch (error) {
    throw new RecoveryRequired(promotion, error, recovery.snapshot);
  }
}

// Promotion rechecks the sidecar because it can change after preflight. Both
// a refusal and a thrown write error require rollback before we report them.
function promoteStagedLockOrRollback(
  writeLock: WriteLock,
  recovery: RecoveryMetadata,
  out: string,
  inputSha256: string
): void {
  let promoted: boolean;
  try {
    promoted = promoteStoryReferenceLock(inputSha256);
  } catch (error) {
    rollback(writeLock, recovery, out, error);
    console.error(
      `error: the source-capture lock could not be updated after ${ARTIFACT} was written, so the ` +
        'artifact has been rolled back and the pin left unchanged.'
    );
    throw error;
  }

  if (!promoted) {
    rollback(
      writeLock,
      recovery,
      out,
      new Error('the staged provenance binding changed or was refused after publication')
    );
    throw new PublicationRefused(
      `error: the staged binding at ${pendingLockSidecar(inputSha256)} was refused after ${ARTIFACT} was ` +
        'written, so it changed mid-run. The artifact has been rolled back and the ' +
        'source-capture lock left unchanged. Re-run `npm run eft:story`.'
    );
  }
  writeLock.reconciled = true;
}

function publishStory(writeLock: WriteLock): void {
  const { out, inputSha256, chapters } = loadAndValidateStoryInput();
  assertStagedProvenance(inputSha256);

  const rollbackDir = mkdtempSync(join(dirname(ARTIFACT), `.${basename(ARTIFACT)}-rollback-`));
  try {
    const snapshot = prepareRollbackSnapshot(rollbackDir);
    const recovery = recordRecoveryMetadata(writeLock.fd, snapshot, out);

    writeLock.reconciled = false;
    try {
      writeFileAtomicSync(ARTIFACT, out);
    } catch (error) {
      // The atomic writer leaves the previous destination intact on failure.
      writeLock.reconciled = true;
      throw error;
    }
    console.log(`wrote ${ARTIFACT} (${out.length} bytes, ${chapters} chapters)`);
    promoteStagedLockOrRollback(writeLock, recovery, out, inputSha256);
  } finally {
    // Keep the snapshot alongside the write lock if rollback was not confirmed.
    if (writeLock.reconciled) discardSnapshot(rollbackDir);
  }
}

function main(): void {
  let writeLock: WriteLock | null = null;
  try {
    writeLock = acquireWriteLock();
    publishStory(writeLock);
  } catch (error) {
    if (error instanceof PublicationRefused || error instanceof RecoveryRequired) {
      console.error(error.message);
      // Exit code rather than process.exit(): always close the fd, releasing
      // the lock pathname only when publication was reconciled.
      process.exitCode = 1;
      return;
    }
    throw error;
  } finally {
    if (writeLock) {
      try {
        closeSync(writeLock.fd);
      } finally {
        if (writeLock.reconciled) rmSync(WRITE_LOCK, { force: true });
      }
    }
  }
}

if (isDirectExecution(import.meta.url)) {
  main();
}
