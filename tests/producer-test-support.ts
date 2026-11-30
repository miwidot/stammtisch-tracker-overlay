import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from './test-support.js';

/**
 * Creates a temp directory under its canonical path. The producer refuses to delete under a root
 * whose real path differs from the one it was given (a guard that must stay strict), and the
 * default temp dir is not canonical on macOS (/var -> /private/var) or Windows (8.3 short names).
 * The OS reclaims these directories; tests never delete them.
 */
export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
}

/**
 * The catalog producer is POSIX-only: a bash cron wrapper, and a release flip that renames a
 * symlink over the `current` symlink, which Windows does not allow. Suites and tests that depend
 * on that are skipped on win32 with this reason; platform-independent logic keeps running there.
 */
const POSIX_ONLY_SKIP: string | false =
  process.platform === 'win32'
    ? 'the producer is POSIX-only (bash wrapper, symlink flip over an existing symlink)'
    : false;

export const describePosix = (name: string, fn: () => void): void =>
  void describe(name, { skip: POSIX_ONLY_SKIP }, fn);

export const itPosix = (name: string, fn: () => void | Promise<void>): void =>
  void it(name, { skip: POSIX_ONLY_SKIP }, fn);
