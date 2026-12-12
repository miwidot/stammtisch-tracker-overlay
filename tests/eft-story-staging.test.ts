/**
 * Tests for the TypeScript story pipeline
 * (scripts/eft-story-wiki.ts, scripts/eft-story-generate.ts,
 * scripts/eft-story-write.ts, scripts/lib/sequence-matcher.ts)
 */

import { describe, expect, it } from './test-support.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath } from 'node:url';
import { join } from 'path';

import { pendingLockSidecar } from '../scripts/eft-story-generate.js';

import { getProjectPaths } from '../src/lib/index.js';
import { makeStoryCapture } from './story-capture.js';

/**
 * A complete provenance record, matching what `commitStoryReferenceLock` stages
 * from `fingerprint()`. Promotion requires every field, so partial locks in these
 * fixtures would be refused as unusable rather than exercising the path intended.
 */
const FULL_LOCK = {
  file: 'data/reference/capture.json',
  sha256: 'a'.repeat(64),
  bytes: 4096,
  clientVersion: 'test-client',
  gameMode: 'pve',
  capturedAt: '2026-06-30T12:00:00Z',
  quests: 12,
  chapterQuests: 3,
  objectiveTexts: 7,
};
// Each case spawns fresh tsx processes; Windows runners take ~5x as long as Linux.
describe('story reference provenance enforcement', { timeout: 30_000 }, () => {
  it('leaves a staged pin generated for different output for its own run', () => {
    // A sidecar can outlive a run whose write never happened, or belong to a
    // concurrent generation whose writer has not run yet. Promoting it beside
    // unrelated data would pin a capture that did not produce the artifact, so
    // the pin is bound to the payload hash the generator staged - and a mismatch
    // is refused without destroying the other run's sidecar.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-mismatch-'));
    const promoted = 'c'.repeat(64);
    // Addressed by the payload being promoted, but carrying another payload's binding.
    const sidecar = join(dir, pendingLockSidecar(promoted));
    const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
    const promote = (hash: string) =>
      spawnSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; console.log(promoteStoryReferenceLock(${JSON.stringify(hash)}));`,
        ],
        { cwd: dir, env: { ...process.env }, stdio: 'pipe' }
      );
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      writeFileSync(
        sidecar,
        `${JSON.stringify({
          lock: FULL_LOCK,
          outputSha256: 'b'.repeat(64),
        })}\n`
      );

      const result = promote(promoted);
      expect(result.status, result.stderr.toString()).toBe(0);
      expect(result.stdout.toString().trim()).toBe('false');
      // The refusal names the mismatched binding, proving this is the addressed
      // sidecar being refused and not a lookup that resolved to a missing file.
      expect(result.stderr.toString()).toMatch(/refused the staged binding/);
      expect(existsSync(lockFile), 'lock written despite payload mismatch').toBe(false);
      // It may belong to a run still in progress, so refusal must not delete it.
      expect(existsSync(sidecar), 'sidecar belonging to another payload was discarded').toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps overlapping generations on separate bindings', () => {
    // Two `npm run eft:story` shells must not consume or invalidate each other's
    // binding: each sidecar is addressed by its own payload hash, so promotion
    // reads, applies and removes only the file naming that payload.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-overlap-'));
    const first = '1'.repeat(64);
    const second = '2'.repeat(64);
    const firstSidecar = join(dir, pendingLockSidecar(first));
    const secondSidecar = join(dir, pendingLockSidecar(second));
    const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
    const promote = (hash: string) =>
      execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; console.log(promoteStoryReferenceLock(${JSON.stringify(hash)}));`,
        ],
        { cwd: dir, env: { ...process.env }, stdio: 'pipe' }
      )
        .toString()
        .trim();
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      writeFileSync(
        firstSidecar,
        `${JSON.stringify({ lock: { ...FULL_LOCK, file: 'data/reference/first.json' }, outputSha256: first })}\n`
      );
      writeFileSync(
        secondSidecar,
        `${JSON.stringify({
          lock: { ...FULL_LOCK, file: 'data/reference/second.json', sha256: 'f'.repeat(64) },
          outputSha256: second,
        })}\n`
      );

      expect(promote(first)).toBe('true');
      expect(JSON.parse(readFileSync(lockFile, 'utf-8')).file).toBe('data/reference/first.json');
      expect(existsSync(firstSidecar)).toBe(false);
      // The other generation's binding is untouched by this promotion.
      expect(existsSync(secondSidecar), "another run's binding was consumed").toBe(true);

      expect(promote(second)).toBe('true');
      expect(JSON.parse(readFileSync(lockFile, 'utf-8')).file).toBe('data/reference/second.json');
      expect(existsSync(secondSidecar)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to replace another run's binding for the same payload", () => {
    // A normal run and a re-pin can emit byte-identical payloads, so they share a
    // binding address. Replacing the other run's binding would let its writer
    // promote the wrong capture and, in the re-pin case, silently confirm the old
    // lock, so staging is exclusive and a different binding is a hard error.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-collision-'));
    const capture = JSON.stringify({
      request: {
        timestamp: '2026-06-30T12:00:00Z',
        url: 'https://gw-pve.example/client/quest_list',
        headers: { 'App-Version': 'test-client' },
      },
      response: {
        body_response: {
          data: [
            {
              _id: '68cbd33676fe74b1e80bfd91',
              conditions: {
                AvailableForFinish: [
                  { conditionType: 'Quest', target: 'aaaaaaaaaaaaaaaaaaaaaaaa' },
                ],
              },
            },
            {
              _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
              conditions: { AvailableForFinish: [{ id: 'bbbbbbbbbbbbbbbbbbbbbbbb' }] },
              localization: { en: { bbbbbbbbbbbbbbbbbbbbbbbb: 'Visit the location' } },
            },
          ],
        },
      },
    });
    const file = join(dir, 'data', 'reference', 'quest_list.json');
    const binding = 'e'.repeat(64);
    const run = (body: string) =>
      spawnSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { loadReference, commitStoryReferenceLock, promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; ${body}`,
        ],
        {
          cwd: dir,
          env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: '0' },
          stdio: 'pipe',
        }
      );
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(file, capture);

      // First run publishes a real lock; it stages, commits and promotes normally.
      const first = spawnSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { loadReference, commitStoryReferenceLock, promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; loadReference(); commitStoryReferenceLock(${JSON.stringify(binding)}); promoteStoryReferenceLock(${JSON.stringify(binding)});`,
        ],
        {
          cwd: dir,
          env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: '1' },
          stdio: 'pipe',
        }
      );
      expect(first.status, first.stderr.toString()).toBe(0);

      // Re-staging the binding this run promoted is idempotent, not a clash.
      const realLock = JSON.parse(
        readFileSync(join(dir, 'scripts', 'story-reference.lock.json'), 'utf-8')
      );
      writeFileSync(
        join(dir, pendingLockSidecar(binding)),
        `${JSON.stringify({ lock: realLock, outputSha256: binding })}\n`
      );
      const repeat = run(`loadReference(); commitStoryReferenceLock('${binding}');`);
      expect(repeat.status, repeat.stderr.toString()).toBe(0);

      // Another capture's binding for the same payload is refused, not replaced.
      const foreign = `${JSON.stringify({
        lock: { ...FULL_LOCK, file: 'data/reference/other.json', sha256: 'f'.repeat(64) },
        outputSha256: binding,
      })}\n`;
      writeFileSync(join(dir, pendingLockSidecar(binding)), foreign);
      const collision = run(`loadReference(); commitStoryReferenceLock('${binding}');`);
      expect(collision.status, collision.stderr.toString()).not.toBe(0);
      expect(collision.stderr.toString()).toMatch(/refusing to replace the staged binding/);
      expect(readFileSync(join(dir, pendingLockSidecar(binding)), 'utf-8')).toBe(foreign);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function stageTestLock(dir: string, lock: object, outputSha256: string) {
    return spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        '--input-type=module',
        '-e',
        `import { commitStoryReferenceLock, setPendingStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/lib/story-lock.ts', import.meta.url).href)}; setPendingStoryReferenceLock(${JSON.stringify(lock)}); commitStoryReferenceLock('${outputSha256}');`,
      ],
      { cwd: dir, encoding: 'utf8' }
    );
  }

  it('accepts lock field reordering while preserving supplemental merge precedence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-key-order-'));
    const outputSha256 = 'c'.repeat(64);
    const sidecar = join(dir, pendingLockSidecar(outputSha256));
    const reverseKeys = (record: object) => Object.fromEntries(Object.entries(record).reverse());
    const supplementalReferences = [
      { ...FULL_LOCK, file: 'data/reference/first.json', sha256: 'e'.repeat(64) },
      { ...FULL_LOCK, file: 'data/reference/second.json', sha256: 'f'.repeat(64) },
    ];
    const combinedCoverage = { quests: 12, chapterQuests: 3, objectiveTexts: 7 };
    const lock = { ...FULL_LOCK, supplementalReferences, combinedCoverage };
    const reordered = reverseKeys({
      ...lock,
      supplementalReferences: supplementalReferences.map(reverseKeys),
      combinedCoverage: reverseKeys(combinedCoverage),
    });
    try {
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      const staged = JSON.stringify({ lock: reordered, outputSha256 });
      writeFileSync(sidecar, staged);
      const accepted = stageTestLock(dir, lock, outputSha256);
      expect(accepted.status, accepted.stderr).toBe(0);
      expect(readFileSync(sidecar, 'utf8')).toBe(staged);

      const swapped = { ...lock, supplementalReferences: [...supplementalReferences].reverse() };
      const refused = stageTestLock(dir, swapped, outputSha256);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(/refusing to replace the staged binding/);
      expect(readFileSync(sidecar, 'utf8')).toBe(staged);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([null, 'f'.repeat(64)])(
    'refuses to reuse a matching lock with binding digest %s',
    (digest) => {
      const dir = mkdtempSync(join(tmpdir(), 'story-pin-binding-digest-'));
      const outputSha256 = 'c'.repeat(64);
      const sidecar = join(dir, pendingLockSidecar(outputSha256));
      try {
        mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
        const staged = JSON.stringify({ lock: FULL_LOCK, outputSha256: digest });
        writeFileSync(sidecar, staged);
        const refused = stageTestLock(dir, FULL_LOCK, outputSha256);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toMatch(/refusing to replace the staged binding.*payload/i);
        expect(refused.stderr).toMatch(
          /If another story run is active, let it finish; otherwise remove/
        );
        expect(readFileSync(sidecar, 'utf8')).toBe(staged);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  /**
   * Run `loadReference()` + `commitStoryReferenceLock()` in a child whose
   * `readFileSync` handles the pending sidecar with `inject`.
   */
  function runStaging(dir: string, file: string, binding: string, inject: string): void {
    const bootstrap = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const read = fs.readFileSync;
      ${inject}
      syncBuiltinESMExports();
      const { loadReference, commitStoryReferenceLock } = await import(${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)});
      loadReference();
      commitStoryReferenceLock(${JSON.stringify(binding)});
    `;
    execFileSync(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', bootstrap],
      {
        cwd: dir,
        env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: '1' },
        stdio: 'pipe',
      }
    );
  }

  it('retries exclusive staging when the sidecar vanishes before the read', () => {
    // `writeFileExclusiveSync` returning false only means the path exists, but
    // another run can promote its binding and remove the sidecar before the read
    // that inspects it. The vanished file must not be mistaken for a conflicting
    // capture: nothing is left to conflict with, so the staging retries.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-vanish-'));
    const file = join(dir, 'data', 'reference', 'quest_list.json');
    const binding = 'c'.repeat(64);
    try {
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(file, makeStoryCapture());
      // A stale binding occupies the address, and the simulated read reports it
      // as already promoted and removed - freeing the path for the retry.
      writeFileSync(join(dir, pendingLockSidecar(binding)), '{ "lock": {} }\n');
      runStaging(
        dir,
        file,
        binding,
        `
        let vanished = false;
        fs.readFileSync = (path, ...args) => {
          if (!vanished && String(path).includes('story-reference.lock.pending')) {
            vanished = true;
            fs.rmSync(path, { force: true });
            const error = new Error('ENOENT: simulated promotion by another run');
            error.code = 'ENOENT';
            throw error;
          }
          return read(path, ...args);
        };
        `
      );

      // The retry staged this run's own binding, not the vanished one.
      const sidecar = join(dir, pendingLockSidecar(binding));
      expect(JSON.parse(readFileSync(sidecar, 'utf-8')).lock).toMatchObject({
        clientVersion: 'test-client',
        gameMode: 'pve',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails after bounded retries when the sidecar keeps vanishing', () => {
    // A pathological race must not spin forever: each retry re-arms the path, so
    // the attempt bound is what ends the loop.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-gone-'));
    const file = join(dir, 'data', 'reference', 'quest_list.json');
    const binding = 'c'.repeat(64);
    try {
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(file, makeStoryCapture());
      writeFileSync(join(dir, pendingLockSidecar(binding)), '{ "lock": {} }\n');
      expect(() =>
        runStaging(
          dir,
          file,
          binding,
          `
        fs.readFileSync = (path, ...args) => {
          if (String(path).includes('story-reference.lock.pending')) {
            // Another run promotes its binding and stages a new one in the same
            // window every time this run tries to inspect the sidecar.
            fs.rmSync(path, { force: true });
            fs.writeFileSync(path, '{ "lock": {} }\\n');
            const error = new Error('ENOENT: simulated promotion by another run');
            error.code = 'ENOENT';
            throw error;
          }
          return read(path, ...args);
        };
        `
        )
      ).toThrow(/kept disappearing/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    JSON.stringify({ outputSha256: 'b'.repeat(64) }), // no lock at all
    JSON.stringify({ lock: { sha256: 'a'.repeat(64) }, outputSha256: null }), // no file
    JSON.stringify({ lock: 'not-an-object', outputSha256: null }),
    // Parses and names a capture, but drops the provenance the lock exists to record.
    JSON.stringify({
      lock: { file: 'data/reference/capture.json', sha256: 'a'.repeat(64) },
      outputSha256: 'b'.repeat(64),
    }),
    JSON.stringify({ lock: { ...FULL_LOCK, bytes: 'not-a-number' } }),
    ...[
      '/absolute/capture.json',
      'C:/absolute/capture.json',
      'C:\\absolute\\capture.json',
      '\\\\server\\capture.json',
      '../capture.json',
      'eft/capture.json',
      'data/eft/capture.json',
      'data/reference/../../capture.json',
      './eft/capture.json',
      'data/reference//capture.json',
      'data/reference/./capture.json',
      'data/reference/capture.json\0',
    ].map((file) => JSON.stringify({ lock: { ...FULL_LOCK, file }, outputSha256: 'b'.repeat(64) })),
    '{ truncated', // never finished being written
  ])('leaves the committed lock intact for unusable sidecar %s', (payload) => {
    // The sidecar lives in the gitignored data/ tree, so an interrupted run or a
    // hand edit can leave JSON that parses but omits `lock`. Serializing that
    // straight through would write the literal `undefined` over the committed
    // lock and break every later run that parses it.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-unusable-'));
    const promoted = 'b'.repeat(64);
    const sidecar = join(dir, pendingLockSidecar(promoted));
    const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
    const committed = `${JSON.stringify({ file: 'data/reference/original.json', sha256: 'a'.repeat(64) }, null, 2)}\n`;
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      writeFileSync(lockFile, committed);

      writeFileSync(sidecar, `${payload}\n`);
      const promoted = execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; console.log(promoteStoryReferenceLock('${'b'.repeat(64)}'));`,
        ],
        { cwd: dir, env: { ...process.env }, stdio: 'pipe' }
      )
        .toString()
        .trim();

      expect(promoted, `promoted an unusable sidecar: ${payload}`).toBe('false');
      expect(readFileSync(lockFile, 'utf-8'), `lock corrupted by: ${payload}`).toBe(committed);
      expect(existsSync(sidecar), `unusable sidecar kept: ${payload}`).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a committed lock that is not a complete provenance record', () => {
    // `{}` used to reach `existsSync(lock.file)` and fail as an opaque TypeError.
    // The committed lock is held to the same contract as a staged one, so it fails
    // by name with the remedy instead.
    const dir = mkdtempSync(join(tmpdir(), 'story-lock-shape-'));
    const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
    const load = () =>
      execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { loadReference } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; try { loadReference(); } catch (error) { console.log(error.message); }`,
        ],
        {
          cwd: dir,
          env: { ...process.env, STORY_REFERENCE_UPDATE_LOCK: '0' },
          stdio: 'pipe',
        }
      )
        .toString()
        .trim();
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });

      writeFileSync(lockFile, '{}\n');
      expect(load()).toMatch(/not a complete provenance record/);

      // A digest-shaped check too: a hand-edited stub must not pass for a real hash.
      writeFileSync(lockFile, `${JSON.stringify({ ...FULL_LOCK, sha256: 'x' })}\n`);
      expect(load()).toMatch(/not a complete provenance record/);

      writeFileSync(lockFile, '{ truncated\n');
      expect(load()).toMatch(/is not valid JSON/);

      // The error names re-pinning as the remedy, so that remedy has to work: an
      // explicit update run treats the unusable lock as absent and replaces it
      // rather than failing before the update path is reached.
      const loadUpdating = () =>
        execFileSync(
          process.execPath,
          [
            '--import',
            import.meta.resolve('tsx'),
            '--input-type=module',
            '-e',
            `import { loadReference } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; try { loadReference(); } catch (error) { console.log(error.message); }`,
          ],
          {
            cwd: dir,
            env: { ...process.env, STORY_REFERENCE_UPDATE_LOCK: '1' },
            stdio: 'pipe',
          }
        )
          .toString()
          .trim();
      for (const broken of ['{}\n', '{ truncated\n']) {
        writeFileSync(lockFile, broken);
        // Gets past readLock to the ordinary "no capture here" failure.
        expect(loadUpdating(), `re-pin blocked by ${broken.trim()}`).not.toMatch(
          /provenance record|not valid JSON/
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a staged pin that is not bound to the payload being committed', () => {
    // `outputSha256: null` used to act as a wildcard, so a sidecar that never
    // recorded which payload it was staged for could be promoted beside unrelated
    // data. The sidecar is now addressed by the payload hash, and the file at
    // that address must also carry that binding.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-unbound-'));
    const promoted = 'b'.repeat(64);
    const sidecar = join(dir, pendingLockSidecar(promoted));
    const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
    const promote = (hash: string) =>
      execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; console.log(promoteStoryReferenceLock(${JSON.stringify(hash)}));`,
        ],
        { cwd: dir, env: { ...process.env }, stdio: 'pipe' }
      )
        .toString()
        .trim();
    const stage = (boundTo: string | null) =>
      writeFileSync(sidecar, `${JSON.stringify({ lock: FULL_LOCK, outputSha256: boundTo })}\n`);
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });

      stage(null);
      expect(promote(promoted), 'promoted an unbound sidecar').toBe('false');
      expect(existsSync(lockFile), 'lock written from an unbound sidecar').toBe(false);

      // The same address with the matching binding is still applied.
      stage(promoted);
      expect(promote(promoted)).toBe('true');
      expect(JSON.parse(readFileSync(lockFile, 'utf-8'))).toMatchObject({ file: FULL_LOCK.file });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeWriterFixture(dir: string) {
    const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
    const dest = join(dir, 'src', 'additions', 'storyChapters.json5');
    const input = join(dir, 'story-final.json');
    const committed = `${JSON.stringify(FULL_LOCK, null, 2)}\n`;
    const previousArtifact = '{ /* previous */ }\n';
    for (const path of ['scripts', 'data/eft', 'src/additions', 'src/schemas']) {
      mkdirSync(join(dir, path), { recursive: true });
    }
    writeFileSync(
      join(dir, 'src', 'schemas', 'story-chapter.schema.json'),
      readFileSync(join(getProjectPaths().schemasDir, 'story-chapter.schema.json'))
    );
    writeFileSync(lockFile, committed);
    writeFileSync(dest, previousArtifact);
    const inputPayload = JSON.stringify({
      'test-chapter': {
        id: 'test-chapter',
        name: 'Test Chapter',
        normalizedName: 'test-chapter',
        wikiLink: 'https://example.test/',
        order: 1,
        chapterQuestId: '68cbd33676fe74b1e80bfd91',
        referenceCoverage: {
          referencedSubquests: 0,
          resolvedSubquests: 0,
          partial: false,
        },
      },
    });
    writeFileSync(input, inputPayload);
    const inputSha256 = createHash('sha256').update(inputPayload).digest('hex');
    const sidecar = join(dir, pendingLockSidecar(inputSha256));

    const writer = new URL('../scripts/eft-story-write.ts', import.meta.url);
    const run = (inject = '') => {
      const bootstrap = `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        ${inject}
        syncBuiltinESMExports();
        process.argv = [process.execPath, ${JSON.stringify(fileURLToPath(writer))}, ${JSON.stringify(input)}];
        await import(${JSON.stringify(writer.href)});
      `;
      const result = spawnSync(
        process.execPath,
        ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', bootstrap],
        { cwd: dir, encoding: 'utf8' }
      );
      if (result.error) throw result.error;
      return result;
    };
    const stage = (lock: object, outputSha256 = inputSha256) => {
      const content = JSON.stringify({ lock, outputSha256 });
      writeFileSync(sidecar, content);
      return content;
    };
    const expectUnchanged = () => {
      expect(readFileSync(dest, 'utf8')).toBe(previousArtifact);
      expect(readFileSync(lockFile, 'utf8')).toBe(committed);
    };
    return { lockFile, dest, sidecar, previousArtifact, run, stage, expectUnchanged };
  }

  it('requires a staged binding before replacing the story artifact', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-write-refuse-'));
    try {
      const fixture = makeWriterFixture(dir);
      fixture.stage(FULL_LOCK, 'b'.repeat(64));
      const mismatched = fixture.run();
      expect(mismatched.status).toBe(1);
      expect(mismatched.stderr).toMatch(/refusing to write.*different payload/);
      fixture.expectUnchanged();

      writeFileSync(fixture.sidecar, '{ truncated\n');
      const unusable = fixture.run();
      expect(unusable.status).toBe(1);
      expect(unusable.stderr).toMatch(/refusing to write.*complete lock/);
      fixture.expectUnchanged();

      rmSync(fixture.sidecar);
      const unbound = fixture.run();
      expect(unbound.status).toBe(1);
      expect(unbound.stderr).toMatch(/refusing to write.*no provenance binding/);
      fixture.expectUnchanged();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses new non-shared pins and can confirm an existing one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-write-mode-'));
    try {
      const fixture = makeWriterFixture(dir);
      const seasonal = { ...FULL_LOCK, gameMode: 'pvp-season' };
      const staged = fixture.stage(seasonal);
      const refused = fixture.run();
      expect(refused.status, refused.stderr).toBe(1);
      expect(refused.stderr).toMatch(/refusing to write.*shared story mode/);
      fixture.expectUnchanged();
      expect(readFileSync(fixture.sidecar, 'utf8')).toBe(staged);

      // A legacy pin can be confirmed, even with a different JSON key order.
      writeFileSync(
        fixture.lockFile,
        JSON.stringify(Object.fromEntries(Object.entries(seasonal).reverse()))
      );
      const accepted = fixture.run();
      expect(accepted.status, accepted.stderr).toBe(0);
      expect(readFileSync(fixture.dest, 'utf8')).not.toBe(fixture.previousArtifact);
      expect(JSON.parse(readFileSync(fixture.lockFile, 'utf8'))).toEqual(seasonal);
      expect(existsSync(fixture.sidecar)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('promotes a staged pin only once the writer replaces the artifact', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-promote-'));
    try {
      const fixture = makeWriterFixture(dir);
      const replacement = {
        ...FULL_LOCK,
        file: 'data/reference/newer.json',
        sha256: 'c'.repeat(64),
      };
      const staged = fixture.stage(replacement);
      const failed = fixture.run(`
        const rename = fs.renameSync;
        fs.renameSync = (source, destination) => {
          if (String(destination).endsWith('storyChapters.json5')) {
            throw new Error('EACCES: simulated artifact write failure');
          }
          return rename(source, destination);
        };
      `);
      expect(failed.status).toBe(1);
      expect(failed.stderr).toMatch(/simulated artifact write failure/);
      fixture.expectUnchanged();
      expect(readFileSync(fixture.sidecar, 'utf8')).toBe(staged);

      const succeeded = fixture.run();
      expect(succeeded.status, succeeded.stderr).toBe(0);
      expect(readFileSync(fixture.dest, 'utf8')).not.toBe(fixture.previousArtifact);
      expect(JSON.parse(readFileSync(fixture.lockFile, 'utf8'))).toEqual(replacement);
      expect(existsSync(fixture.sidecar)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
