import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sourceSection } from './source-registry.js';

function files(directory: string, prefix: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return files(join(directory, entry.name), relative);
    return entry.name.endsWith('.json5') ? [relative] : [];
  });
}

/** Every published source needs a comparison or an explicit unsupported-data report. */
export function assertComparisonCoverage(sourceDir: string): void {
  const unknown = ['overrides', 'additions']
    .flatMap((kind) => files(join(sourceDir, kind), kind))
    .filter((file) => !sourceSection(file)?.comparison);
  if (unknown.length) {
    throw new Error(`No upstream comparison coverage registered for: ${unknown.join(', ')}`);
  }
}
