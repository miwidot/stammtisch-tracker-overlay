/**
 * Tests for the TypeScript story pipeline
 * (scripts/eft-story-wiki.ts, scripts/eft-story-generate.ts,
 * scripts/eft-story-write.ts, scripts/lib/sequence-matcher.ts)
 */

import { describe, expect, it } from './test-support.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';

import { join } from 'path';

import { pendingLockSidecar } from '../scripts/eft-story-generate.js';

import { makeStoryCapture } from './story-capture.js';

/**
 * Binding token used by the loadReference-only helpers below; it only has to be
 * equal between `commitStoryReferenceLock` and `promoteStoryReferenceLock`.
 */
const STAGE_SHA = 'd'.repeat(64);

// Each case spawns fresh tsx processes; Windows runners take ~5x as long as Linux.
describe('story reference provenance enforcement', { timeout: 30_000 }, () => {
  it('requires a lock, verifies relocated bytes, and refreshes request provenance only on opt-in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-'));
    const capture = JSON.stringify({
      request: {
        timestamp: '2026-06-30T12:00:00Z',
        url: 'https://gw-pve.example/client/quest_list',
        headers: { 'App-Version': 'test-client' },
      },
      response: {
        timestamp: 'wrong-response-time',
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
    const lockFile = join(dir, 'scripts/story-reference.lock.json');
    const run = (update = '0') =>
      execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { loadReference, commitStoryReferenceLock, promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; loadReference(); commitStoryReferenceLock('${STAGE_SHA}'); promoteStoryReferenceLock('${STAGE_SHA}');`,
        ],
        {
          cwd: dir,
          env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: update },
          stdio: 'pipe',
        }
      );
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(file, capture);
      expect(() => run()).toThrow(/no scripts\/story-reference.lock.json/);
      run('1');
      const lock = JSON.parse(readFileSync(lockFile, 'utf-8'));
      expect(lock).toMatchObject({
        file: 'data/reference/quest_list.json',
        capturedAt: '2026-06-30T12:00:00Z',
        clientVersion: 'test-client',
        gameMode: 'pve',
        sha256: createHash('sha256').update(capture).digest('hex'),
      });
      writeFileSync(lockFile, JSON.stringify({ ...lock, clientVersion: 'wrong' }));
      expect(() => run()).toThrow(/provenance mismatch for clientVersion/);
      writeFileSync(
        lockFile,
        JSON.stringify({ ...lock, file: 'data/reference/moved/original.json' })
      );
      expect(() => run()).not.toThrow();
      expect(JSON.parse(readFileSync(lockFile, 'utf-8')).file).toBe(
        'data/reference/moved/original.json'
      );
      writeFileSync(file, `${capture}\n`);
      expect(() => run()).toThrow(/does not match/);
      const before = readFileSync(lockFile, 'utf-8');
      writeFileSync(file, JSON.stringify({ data: [{ _id: '68cbd33676fe74b1e80bfd91' }] }));
      expect(() => run('1')).toThrow(/no chapter quests or objective texts/);
      expect(readFileSync(lockFile, 'utf-8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('canonicalizes re-pin inputs and rejects sources outside data/reference/ including directory-link escapes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-path-'));
    const capture = makeStoryCapture();
    const source = join(dir, 'data', 'reference', 'nested', 'quest_list.json');
    const outside = join(dir, 'outside.json');
    const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
    const run = (file: string, update = '1') =>
      execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { loadReference, commitStoryReferenceLock, promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; loadReference(); commitStoryReferenceLock('${STAGE_SHA}'); promoteStoryReferenceLock('${STAGE_SHA}');`,
        ],
        {
          cwd: dir,
          env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: update },
          stdio: 'pipe',
        }
      );
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'data', 'reference', 'nested'), { recursive: true });
      writeFileSync(source, capture);
      writeFileSync(outside, capture);
      const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';
      symlinkSync(
        join(dir, 'data', 'reference', 'nested'),
        join(dir, 'data', 'reference', 'alias'),
        directoryLink
      );
      symlinkSync(dir, join(dir, 'data', 'reference', 'escape-directory'), directoryLink);
      symlinkSync(
        join(dir, 'data', 'reference', 'nested'),
        join(dir, 'outside-alias'),
        directoryLink
      );

      for (const file of [
        source,
        'data/reference/nested/quest_list.json',
        './data/reference/nested/../nested/quest_list.json',
        'data/reference/alias/quest_list.json',
      ]) {
        expect(() => run(file), file).not.toThrow();
        expect(JSON.parse(readFileSync(lockFile, 'utf-8')).file).toBe(
          'data/reference/nested/quest_list.json'
        );
      }
      const before = readFileSync(lockFile, 'utf-8');
      for (const file of [
        outside,
        'data/reference/../outside.json',
        'data/reference/escape-directory/outside.json',
        'outside-alias/quest_list.json',
      ]) {
        expect(() => run(file), file).toThrow(/source must be a capture under/);
        expect(readFileSync(lockFile, 'utf-8')).toBe(before);
        expect(existsSync(join(dir, pendingLockSidecar(STAGE_SHA)))).toBe(false);
      }

      // Matching bytes do not authorize reading outside the capture directory.
      expect(() => run(outside, '0')).toThrow(/source must be a capture under/);
      expect(readFileSync(lockFile, 'utf-8')).toBe(before);
      const relocated = join(dir, 'data', 'reference', 'relocated.json');
      writeFileSync(relocated, capture);
      expect(() => run(relocated, '0')).not.toThrow();
      writeFileSync(relocated, `${capture}\n`);
      expect(() => run(relocated, '0')).toThrow(/does not match/);
      expect(readFileSync(lockFile, 'utf-8')).toBe(before);

      // The reference directory itself cannot redirect to the project root.
      rmSync(join(dir, 'data', 'reference'), { recursive: true, force: true });
      symlinkSync(dir, join(dir, 'data', 'reference'), directoryLink);
      expect(() => run('data/reference/outside.json')).toThrow(/source must be a capture under/);
      expect(readFileSync(lockFile, 'utf-8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('canonicalizes file symlinks and rejects file symlink escapes', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-file-link-'));
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      const source = join(dir, 'data', 'reference', 'quest_list.json');
      const outside = join(dir, 'outside.json');
      writeFileSync(source, makeStoryCapture());
      writeFileSync(outside, makeStoryCapture());
      try {
        symlinkSync(source, join(dir, 'data', 'reference', 'alias.json'), 'file');
      } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
          t.skip('File symlinks require Windows Developer Mode or elevated privileges');
          return;
        }
        throw error;
      }
      symlinkSync(outside, join(dir, 'data', 'reference', 'escape.json'), 'file');
      symlinkSync(source, join(dir, 'outside-alias.json'), 'file');
      const run = (file: string) =>
        execFileSync(
          process.execPath,
          [
            '--import',
            import.meta.resolve('tsx'),
            '--input-type=module',
            '-e',
            `import { loadReference, commitStoryReferenceLock, promoteStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; loadReference(); commitStoryReferenceLock('${STAGE_SHA}'); promoteStoryReferenceLock('${STAGE_SHA}');`,
          ],
          {
            cwd: dir,
            env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: '1' },
            stdio: 'pipe',
          }
        );
      expect(() => run('data/reference/alias.json')).not.toThrow();
      const lockFile = join(dir, 'scripts', 'story-reference.lock.json');
      const before = readFileSync(lockFile, 'utf8');
      expect(JSON.parse(before).file).toBe('data/reference/quest_list.json');
      for (const file of ['data/reference/escape.json', 'outside-alias.json']) {
        expect(() => run(file)).toThrow(/source must be a capture under/);
        expect(readFileSync(lockFile, 'utf8')).toBe(before);
        expect(existsSync(join(dir, pendingLockSidecar(STAGE_SHA)))).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stages a re-pin without writing it until generation is committed', () => {
    // A capture can resolve chapter data yet still fail a later per-chapter
    // validation. The lock is the only record of which capture produced the
    // committed chapters, so it must not be re-pinned by a run that never got
    // as far as emitting them.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-defer-'));
    const capture = makeStoryCapture();
    const file = join(dir, 'data', 'reference', 'quest_list.json');
    const lockFile = join(dir, 'scripts/story-reference.lock.json');
    const runScript = (body: string) =>
      execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { loadReference, commitStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; ${body}`,
        ],
        {
          cwd: dir,
          env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: '1' },
          stdio: 'pipe',
        }
      );
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(file, capture);

      // loadReference alone stages the pin; nothing is written.
      runScript('loadReference();');
      expect(existsSync(lockFile)).toBe(false);

      // Simulating a validation failure after loadReference still writes nothing.
      expect(() =>
        runScript('loadReference(); throw new Error("late validation failed");')
      ).toThrow();
      expect(existsSync(lockFile)).toBe(false);

      // Only an explicit commit stages it, now to the sidecar the writer promotes.
      runScript(`loadReference(); commitStoryReferenceLock('${STAGE_SHA}');`);
      expect(existsSync(lockFile)).toBe(false);
      const sidecar = join(dir, pendingLockSidecar(STAGE_SHA));
      expect(existsSync(sidecar)).toBe(true);
      expect(JSON.parse(readFileSync(sidecar, 'utf-8')).lock).toMatchObject({
        sha256: createHash('sha256').update(capture).digest('hex'),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-selects a usable capture over a higher-ranked capture with no objective text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-usable-'));
    const capture = makeStoryCapture();
    const empty = JSON.parse(capture);
    const [chapter] = empty.response.body_response.data;
    empty.response.body_response.data = [chapter, { ...chapter, _id: '68cbcdc4c964ab83cc0c928e' }];
    const usable = 'quest_list-usable.json';
    try {
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(join(dir, 'data', 'reference', usable), capture);
      writeFileSync(
        join(dir, 'data', 'reference', 'quest_list-no-texts.json'),
        JSON.stringify(empty)
      );
      execFileSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '-e',
          `import { loadReference, commitStoryReferenceLock } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; loadReference(); commitStoryReferenceLock('${STAGE_SHA}');`,
        ],
        {
          cwd: dir,
          env: {
            ...process.env,
            STORY_REFERENCE: '',
            STORY_REFERENCE_SUPPLEMENTS: undefined,
            STORY_REFERENCE_UPDATE_LOCK: '1',
          },
          stdio: 'pipe',
        }
      );
      const staged = JSON.parse(readFileSync(join(dir, pendingLockSidecar(STAGE_SHA)), 'utf8'));
      expect(staged.lock).toMatchObject({ file: `data/reference/${usable}`, objectiveTexts: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to pin a capture from a mode the storyline is not shared with', () => {
    // The committed addition is stamped "shared between PVP and PVE". A seasonal
    // character is a separate progression with independently divergent quest
    // data, and an advanced one can out-score every other capture on chapter
    // coverage, so discovery and explicit replacement both have to exclude it.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-mode-'));
    const seasonal = JSON.stringify({
      request: {
        timestamp: '2026-06-30T12:00:00Z',
        url: 'https://gw-pvp-season.example/client/quest_list',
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
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(file, seasonal);
      expect(() =>
        execFileSync(
          process.execPath,
          [
            '--import',
            import.meta.resolve('tsx'),
            '--input-type=module',
            '-e',
            `import { loadReference } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; loadReference();`,
          ],
          {
            cwd: dir,
            env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: '1' },
            stdio: 'pipe',
          }
        )
      ).toThrow(/pvp-season.*shared between regular and pve|shared between regular and pve/s);
      expect(existsSync(join(dir, 'scripts/story-reference.lock.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to pin a capture whose mode cannot be identified', () => {
    // "Unknown" is not a safe default here: a capture with no recognizable
    // request URL cannot be shown to belong to the shared storyline's modes, and
    // accepting it would let a seasonal-derived capture through the same gap.
    const dir = mkdtempSync(join(tmpdir(), 'story-pin-unknown-'));
    const unknownMode = JSON.stringify({
      data: [
        {
          _id: '68cbd33676fe74b1e80bfd91',
          conditions: {
            AvailableForFinish: [{ conditionType: 'Quest', target: 'aaaaaaaaaaaaaaaaaaaaaaaa' }],
          },
        },
        {
          _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          conditions: { AvailableForFinish: [{ id: 'bbbbbbbbbbbbbbbbbbbbbbbb' }] },
          localization: { en: { bbbbbbbbbbbbbbbbbbbbbbbb: 'Visit the location' } },
        },
      ],
    });
    const file = join(dir, 'data', 'reference', 'quest_list.json');
    try {
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'data', 'eft'), { recursive: true });
      mkdirSync(join(dir, 'data', 'reference'), { recursive: true });
      writeFileSync(file, unknownMode);
      expect(() =>
        execFileSync(
          process.execPath,
          [
            '--import',
            import.meta.resolve('tsx'),
            '--input-type=module',
            '-e',
            `import { loadReference } from ${JSON.stringify(new URL('../scripts/eft-story-generate.ts', import.meta.url).href)}; loadReference();`,
          ],
          {
            cwd: dir,
            env: { ...process.env, STORY_REFERENCE: file, STORY_REFERENCE_UPDATE_LOCK: '1' },
            stdio: 'pipe',
          }
        )
      ).toThrow(/unknown/);
      expect(existsSync(join(dir, 'scripts/story-reference.lock.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
