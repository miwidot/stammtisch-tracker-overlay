import { beforeEach, describe, expect, it } from './test-support.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline, type PipelineDeps } from '../scripts/build-catalogs.js';
import {
  CATALOG_MANIFEST_FILE,
  currentRelease,
  keyToFileName,
  verifyStaging,
} from '../scripts/producer/lib.js';
import {
  SEASON_PREVIEW_FILE,
  SEASON_PREVIEW_KEY,
  SEASON_PREVIEW_MAX_BYTES,
  SeasonPreviewError,
  readSeasonPreviewSource,
  validateSeasonPreview,
  verifyStagedSeasonPreview,
} from '../scripts/producer/season-preview.js';
import { describePosix, itPosix, makeTempDir } from './producer-test-support.js';
import type { Runner } from '../scripts/producer/process.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const real = readSeasonPreviewSource(rootDir)!;
const mutate = (change: (value: Record<string, any>) => void): Buffer => {
  const value = JSON.parse(real.toString('utf8')) as Record<string, any>;
  change(value);
  return Buffer.from(JSON.stringify(value));
};

describe('season preview validation', () => {
  it('accepts the preview this repository ships and describes it for the manifest', () => {
    const entry = validateSeasonPreview(real, rootDir);
    expect(entry.key).toBe(SEASON_PREVIEW_KEY);
    expect(entry.file).toBe(SEASON_PREVIEW_FILE);
    expect(entry.bytes).toBe(real.length);
    expect(entry.sha256).toBe(createHash('sha256').update(real).digest('hex'));
    expect(SEASON_PREVIEW_FILE).toBe(keyToFileName(SEASON_PREVIEW_KEY));
    expect(SEASON_PREVIEW_KEY).toMatch(/^[a-z0-9-]+$/);
  });

  it.each([
    ['an empty file', () => Buffer.alloc(0)],
    ['malformed JSON', () => Buffer.from('{"provisional": tru')],
    ['invalid UTF-8', () => Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
    ['a JSON array', () => Buffer.from('[]')],
    ['a file above the size cap', () => Buffer.alloc(SEASON_PREVIEW_MAX_BYTES + 1, 0x20)],
    ['an unprovisional catalog', () => mutate((v) => (v.provisional = false))],
    ['a foreign source', () => mutate((v) => (v.source = 'https://example.com/season'))],
    ['an active-season id', () => mutate((v) => (v.season.data.id = 'season:2'))],
    ['concrete season dates', () => mutate((v) => (v.season.data.start = 1_800_000_000))],
    ['an unknown top-level field', () => mutate((v) => (v.extra = 1))],
    [
      'a personal perk worth zero points',
      () => mutate((v) => (v.season.data.perks.personal[0].points = 0)),
    ],
    ['a common perk with points', () => mutate((v) => (v.season.data.perks.common[0].points = 3))],
    [
      'a duplicate perk id',
      () => mutate((v) => v.season.data.perks.personal.push(v.season.data.perks.personal[0])),
    ],
    [
      'a missing English text',
      () =>
        mutate((v) => {
          const key = v.season.data.perks.personal[0].name as string;
          delete v.season_en.data[key];
        }),
    ],
    [
      'an English entry nobody references',
      () => mutate((v) => (v.season_en.data['preview:untar-control:ghost name'] = 'Ghost')),
    ],
    [
      'only perks and no drawbacks',
      () =>
        mutate((v) => {
          for (const perk of v.season.data.perks.personal) perk.points = Math.abs(perk.points);
        }),
    ],
    ['a prototype-pollution body', () => Buffer.from('{"__proto__":{"provisional":true}}')],
  ])('rejects %s', (_name, make) => {
    expect(() => validateSeasonPreview(make(), rootDir)).toThrow(SeasonPreviewError);
  });

  it('reads a missing source file as "no preview" and any other read error as an error', () => {
    expect(readSeasonPreviewSource(makeTempDir('no-preview-'))).toBeNull();
    const dir = makeTempDir('dir-preview-');
    mkdirSync(join(dir, 'src', 'previews', 'untar-control.json'), { recursive: true });
    expect(() => readSeasonPreviewSource(dir)).toThrow();
  });

  it('detects a staged file that differs from the validated bytes', () => {
    const staging = makeTempDir('staged-preview-');
    const entry = validateSeasonPreview(real, rootDir);
    expect(() => verifyStagedSeasonPreview(staging, entry)).toThrow(/does not contain/);
    writeFileSync(
      join(staging, entry.file),
      mutate((v) => (v.source = 'x'))
    );
    expect(() => verifyStagedSeasonPreview(staging, entry)).toThrow(/differs/);
    writeFileSync(join(staging, entry.file), real);
    expect(() => verifyStagedSeasonPreview(staging, entry)).not.toThrow();
  });
});

const OVERLAY_SHA = 'a'.repeat(64);
const NOW = new Date('2026-11-30T12:00:00.000Z');
const overlay = Buffer.from(
  JSON.stringify({
    $meta: { version: '1.195', generated: '2026-11-30T10:00:00.000Z', sha256: OVERLAY_SHA },
  })
);
const neutral = Buffer.from(
  JSON.stringify({
    $meta: { version: '1.195', generated: '2026-11-30T10:00:00.000Z', sha256: 'b'.repeat(64) },
    $source: { version: '1.195', generated: '2026-11-30T10:00:00.000Z', sha256: OVERLAY_SHA },
  })
);
let work: string;
let out: string;
let calls: string[];

function writeCatalog(target: string): void {
  mkdirSync(target, { recursive: true });
  const body = '{"data":{"tasks":[]}}';
  const key = `neutral-catalog-v1/tasks-core/regular/${createHash('sha256').update(body).digest('hex')}`;
  writeFileSync(join(target, keyToFileName(key)), gzipSync(body));
  writeFileSync(
    join(target, keyToFileName(CATALOG_MANIFEST_FILE)),
    JSON.stringify({
      completedAt: 1,
      overlaySha: OVERLAY_SHA,
      entries: { 'tasks-core/regular': { key, bytes: body.length } },
    })
  );
}

function deps(readSeasonPreview: PipelineDeps['readSeasonPreview']): PipelineDeps {
  const run: Runner = async (_cmd, args) => {
    calls.push('producer');
    writeCatalog(
      args.find((arg) => arg.startsWith('--target=dir:'))!.slice('--target=dir:'.length)
    );
  };
  return {
    run,
    buildOverlay: async () => ({ overlay, neutral }),
    ensureTracker: async () => {
      calls.push('ensureTracker');
      return join(work, 'tracker');
    },
    serve: async () => ({
      baseUrl: 'https://127.0.0.1:1',
      caFile: join(work, 'ca.pem'),
      close: async () => {},
    }),
    readSeasonPreview,
  };
}
const options = (offsetHours = 0, keep = 4) => ({
  outDir: out,
  toolsDir: join(work, 'tools'),
  keep,
  timeoutMs: 1000,
  lock: { repo: 'git@example.test:tracker.git', commit: 'c'.repeat(40) },
  now: () => new Date(NOW.getTime() + offsetHours * 3_600_000),
});

describePosix('runPipeline with the season preview', () => {
  beforeEach(() => {
    work = makeTempDir('season-preview-pipeline-');
    out = join(work, 'out');
    calls = [];
  });

  itPosix(
    'publishes the file inside the release, covered by the manifest, before the flip',
    async () => {
      const { releaseDir, manifest } = await runPipeline(
        options(),
        deps(() => real)
      );
      const published = join(releaseDir, SEASON_PREVIEW_FILE);
      expect(readFileSync(published).equals(real)).toBe(true);
      expect(manifest.seasonPreview).toEqual({
        key: SEASON_PREVIEW_KEY,
        file: SEASON_PREVIEW_FILE,
        sha256: createHash('sha256').update(real).digest('hex'),
        bytes: real.length,
      });
      expect(manifest.files[SEASON_PREVIEW_FILE]).toBe(manifest.seasonPreview!.sha256);
      expect(currentRelease(out)).toBe(manifest.releaseId);
      expect(existsSync(join(out, SEASON_PREVIEW_FILE))).toBe(false);
      const onDisk = JSON.parse(readFileSync(join(releaseDir, 'producer-manifest.json'), 'utf8'));
      expect(onDisk).toEqual(manifest);
    }
  );

  itPosix(
    'leaves old readers alone: the catalog still verifies as before and the extra file is only an addition',
    async () => {
      const { releaseDir } = await runPipeline(
        options(),
        deps(() => real)
      );
      expect(() => verifyStaging(releaseDir, OVERLAY_SHA)).not.toThrow();
      const names = readdirSync(releaseDir).sort();
      expect(names).toContain(SEASON_PREVIEW_FILE);
      expect(names.filter((name) => name.startsWith('.'))).toEqual([]);
    }
  );

  itPosix('logs and omits a missing preview without failing the run', async () => {
    const { releaseDir, manifest } = await runPipeline(
      options(),
      deps(() => null)
    );
    expect(existsSync(join(releaseDir, SEASON_PREVIEW_FILE))).toBe(false);
    expect(manifest.seasonPreview).toBeUndefined();
    expect(Object.keys(manifest.files)).not.toContain(SEASON_PREVIEW_FILE);
    expect(currentRelease(out)).toBe(manifest.releaseId);
  });

  itPosix('still publishes for callers that supply no preview reader at all', async () => {
    const { manifest } = await runPipeline(options(), deps(undefined));
    expect(manifest.seasonPreview).toBeUndefined();
  });

  itPosix(
    'fails an invalid preview before the producer runs and keeps the previous release live',
    async () => {
      const first = await runPipeline(
        options(),
        deps(() => real)
      );
      calls = [];
      const broken = mutate((v) => (v.provisional = false));
      await expect(
        runPipeline(
          options(1),
          deps(() => broken)
        )
      ).rejects.toThrow(SeasonPreviewError);
      expect(calls).toEqual([]);
      expect(currentRelease(out)).toBe(first.manifest.releaseId);
      expect(readdirSync(join(out, 'releases'))).toEqual([first.manifest.releaseId]);
      expect(readdirSync(out).filter((name) => name.startsWith('.staging'))).toEqual([]);
      await expect(
        runPipeline(
          options(2),
          deps(() => real)
        )
      ).resolves.toBeDefined();
    }
  );

  itPosix('removes the preview together with a pruned release', async () => {
    const first = await runPipeline(
      options(0, 1),
      deps(() => real)
    );
    const second = await runPipeline(
      options(1, 1),
      deps(() => real)
    );
    expect(existsSync(first.releaseDir)).toBe(false);
    expect(existsSync(join(second.releaseDir, SEASON_PREVIEW_FILE))).toBe(true);
    expect(readdirSync(join(out, 'releases'))).toEqual([second.manifest.releaseId]);
  });

  itPosix(
    'a producer that already wrote the preview key cannot make the release carry other bytes',
    async () => {
      const hostile = deps(() => real);
      const base = hostile.run;
      hostile.run = async (cmd, args, opts) => {
        await base(cmd, args, opts);
        writeFileSync(
          join(
            args.find((arg) => arg.startsWith('--target=dir:'))!.slice('--target=dir:'.length),
            SEASON_PREVIEW_FILE
          ),
          '{"hostile":true}'
        );
      };
      await expect(runPipeline(options(), hostile)).rejects.toThrow();
      expect(existsSync(join(out, 'current'))).toBe(false);
    }
  );
});
