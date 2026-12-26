import { execFileSync, spawnSync } from 'node:child_process';

const trackedFiles = execFileSync(
  'git',
  [
    'ls-files',
    '-z',
    '--',
    ':(glob)src/**/*.cjs',
    ':(glob)src/**/*.mjs',
    ':(glob)scripts/**/*.cjs',
    ':(glob)scripts/**/*.mjs',
  ],
  { encoding: 'utf8' }
);

for (const file of trackedFiles.split('\0').filter(Boolean)) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = 1;
}
