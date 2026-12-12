import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyReleaseArtifact } from '../scripts/verify-release-artifact.js';
import { describe, expect, it } from './test-support.js';

const meta = { version: '1.218', generated: '2026-12-12T00:00:00.000Z' };

function signedArtifact(metadata: Record<string, unknown> = meta, entry = { count: 1 }) {
  const content = { tasks: { task: entry }, $meta: metadata };
  const sha256 = createHash('sha256')
    .update(JSON.stringify(content, null, 2))
    .digest('hex');
  return { ...content, $meta: { ...metadata, sha256 } };
}

function serialize(artifact: unknown): Buffer {
  return Buffer.from(JSON.stringify(artifact));
}

describe('verifyReleaseArtifact', () => {
  it('returns a tag for a signed artifact', () => {
    expect(verifyReleaseArtifact(serialize(signedArtifact()))).toBe('v1.218');
  });

  it.each([
    ['non-object overlay', [], /Overlay must be a JSON object/],
    ['missing metadata', {}, /Overlay metadata is missing/],
    [
      'invalid version',
      signedArtifact({ ...meta, version: '1.218\nother=x' }),
      /Overlay version is invalid/,
    ],
    [
      'invalid timestamp',
      signedArtifact({ ...meta, generated: 'invalid' }),
      /Overlay generated timestamp is invalid/,
    ],
    ['invalid digest', { $meta: { ...meta, sha256: 'abc' } }, /Overlay SHA256 metadata is invalid/],
    [
      'mismatched digest',
      { ...signedArtifact(), tasks: {} },
      /Overlay SHA256 does not match its content/,
    ],
  ] as const)('rejects %s', (_name, artifact, message) => {
    expect(() => verifyReleaseArtifact(serialize(artifact))).toThrow(message);
  });

  it('rejects invalid JSON', () => {
    expect(() => verifyReleaseArtifact(Buffer.from('{'))).toThrow(/Overlay is not valid JSON/);
  });

  it('rejects oversized input before parsing', () => {
    expect(() => verifyReleaseArtifact(Buffer.alloc(32 * 1024 * 1024 + 1))).toThrow(
      /Overlay exceeds 33554432 bytes/
    );
  });

  it('writes the primary tag only after both artifacts verify', () => {
    const directory = mkdtempSync(join(tmpdir(), 'overlay-release-artifact-'));
    try {
      const dist = join(directory, 'dist');
      mkdirSync(dist);
      const primary = join(dist, 'overlay.json');
      const neutral = join(dist, 'overlay-neutral.json');
      const output = join(directory, 'github-output');
      const script = fileURLToPath(
        new URL('../scripts/verify-release-artifact.ts', import.meta.url)
      );
      const loader = import.meta.resolve('tsx');
      const run = (githubOutput: string | undefined = output) =>
        spawnSync(process.execPath, ['--import', loader, script], {
          cwd: directory,
          env: { ...process.env, GITHUB_OUTPUT: githubOutput },
          encoding: 'utf8',
        });

      writeFileSync(primary, serialize(signedArtifact()));
      writeFileSync(neutral, serialize({ ...signedArtifact(), tasks: {} }));
      const failure = run();
      expect(failure.error).toBeUndefined();
      expect(failure.status).toBe(1);
      expect(failure.stderr).toContain('Overlay SHA256 does not match its content');
      expect(existsSync(output)).toBe(false);

      writeFileSync(
        neutral,
        serialize(signedArtifact({ ...meta, version: '1.218.0' }, { count: 2 }))
      );
      const missingOutput = run('');
      expect(missingOutput.error).toBeUndefined();
      expect(missingOutput.status).toBe(1);
      expect(missingOutput.stderr).toContain('GITHUB_OUTPUT is required');
      expect(existsSync(output)).toBe(false);

      const success = run();
      expect(success.error).toBeUndefined();
      expect(success.status).toBe(0);
      expect(readFileSync(output, 'utf8')).toBe('artifact_tag=v1.218\n');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
