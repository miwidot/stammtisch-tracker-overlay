/**
 * The provisional Season 2 catalog (`src/previews/untar-control.json`) as part of a catalog
 * release. The tracker reads it from `TARKOV_DATA_DIR/current` instead of fetching it from
 * GitHub with a token (tracker FORK.md 3.18), so it travels with the release: validated before
 * anything is built, written into the staging directory, covered by the release manifest and
 * removed together with the release by pruning.
 *
 * Free of network and child-process work like the rest of the producer library.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv from 'ajv';
import { keyToFileName } from './lib.js';

/** Key the tracker reads (its `SEASON_PREVIEW_KEY`); a plain name, so file name equals key. */
export const SEASON_PREVIEW_KEY = 'season-preview-untar-control';
/** Same bound the tracker applies when reading; the real file is about 31 KB. */
export const SEASON_PREVIEW_MAX_BYTES = 256 * 1024;
export const SEASON_PREVIEW_FILE = keyToFileName(SEASON_PREVIEW_KEY);

const PREVIEW_ID = 'preview:untar-control';
const PREVIEW_SOURCE = 'https://t.me/escapefromtarkovEN/7003';

export interface SeasonPreviewEntry {
  key: string;
  file: string;
  sha256: string;
  bytes: number;
}

export class SeasonPreviewError extends Error {
  constructor(message: string) {
    super(`Season preview is invalid: ${message}`);
    this.name = 'SeasonPreviewError';
  }
}

type Perk = { id: string; name: string; description: string; points: number | null };
type Preview = {
  season: {
    data: {
      name: string;
      start: number | null;
      end: number | null;
      perks: { common: Perk[]; personal: Perk[] };
    };
  };
  season_en: { data: Record<string, string> };
};

let compiled: ReturnType<Ajv['compile']> | undefined;
function validator(rootDir: string): ReturnType<Ajv['compile']> {
  if (!compiled) {
    const schema = JSON.parse(
      readFileSync(resolve(rootDir, 'src', 'schemas', 'season-preview.schema.json'), 'utf8')
    ) as object;
    compiled = new Ajv({ allErrors: true, strict: false }).compile(schema);
  }
  return compiled;
}

/**
 * Beyond the JSON Schema: the tracker accepts a preview only when its translation table lines up
 * exactly with the perk names and descriptions and the ids are unique, so the same rules gate the
 * release here instead of surfacing as a 503 after the flip.
 */
function checkConsistency(preview: Preview): void {
  const { name, perks, start, end } = preview.season.data;
  // The schema allows dates; the tracker serves only a preview whose dates are still unknown.
  if (start !== null || end !== null) throw new SeasonPreviewError('season dates must be unknown');
  const all = [...perks.common, ...perks.personal];
  if (new Set(all.map((perk) => perk.id)).size !== all.length) {
    throw new SeasonPreviewError('duplicate perk ids');
  }
  const expected = new Set<string>([name]);
  for (const perk of all) {
    if (perk.name !== `${perk.id} name` || perk.description !== `${perk.id} description`) {
      throw new SeasonPreviewError(`perk ${perk.id} does not reference its own translation keys`);
    }
    expected.add(perk.name);
    expected.add(perk.description);
  }
  const actual = Object.keys(preview.season_en.data);
  if (actual.length !== expected.size || !actual.every((key) => expected.has(key))) {
    throw new SeasonPreviewError(
      'the English table does not match the perk names and descriptions'
    );
  }
  if (!perks.personal.some(({ points }) => (points ?? 0) > 0)) {
    throw new SeasonPreviewError('no perk with positive points');
  }
  if (!perks.personal.some(({ points }) => (points ?? 0) < 0)) {
    throw new SeasonPreviewError('no drawback with negative points');
  }
}

/** Throws a SeasonPreviewError unless the bytes are a complete, valid preview. */
export function validateSeasonPreview(bytes: Buffer, rootDir: string): SeasonPreviewEntry {
  if (bytes.length === 0) throw new SeasonPreviewError('the file is empty');
  if (bytes.length > SEASON_PREVIEW_MAX_BYTES) {
    throw new SeasonPreviewError(
      `${bytes.length} bytes exceed the ${SEASON_PREVIEW_MAX_BYTES} limit`
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new SeasonPreviewError('not valid UTF-8 JSON');
  }
  const validate = validator(rootDir);
  if (!validate(value)) {
    const first = validate.errors?.[0];
    throw new SeasonPreviewError(`${first?.instancePath || '/'} ${first?.message ?? 'schema'}`);
  }
  const preview = value as Preview & { source: string; season: { data: { id: string } } };
  if (preview.source !== PREVIEW_SOURCE || preview.season.data.id !== PREVIEW_ID) {
    throw new SeasonPreviewError('wrong season or source');
  }
  checkConsistency(preview);
  return {
    key: SEASON_PREVIEW_KEY,
    file: SEASON_PREVIEW_FILE,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  };
}

/** Reads the source file; null (not an error) when the repository carries no preview. */
export function readSeasonPreviewSource(rootDir: string): Buffer | null {
  try {
    return readFileSync(join(rootDir, 'src', 'previews', 'untar-control.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Writes the validated bytes into a staging directory under the key the tracker reads. */
export function stageSeasonPreview(stagingDir: string, bytes: Buffer): void {
  writeFileSync(join(stagingDir, SEASON_PREVIEW_FILE), bytes, { flag: 'wx' });
}

/** After staging and before the flip: the release must hold exactly the validated file. */
export function verifyStagedSeasonPreview(stagingDir: string, entry: SeasonPreviewEntry): void {
  let staged: Buffer;
  try {
    staged = readFileSync(join(stagingDir, entry.file));
  } catch {
    throw new SeasonPreviewError('the release does not contain the preview file');
  }
  if (
    staged.length !== entry.bytes ||
    createHash('sha256').update(staged).digest('hex') !== entry.sha256
  ) {
    throw new SeasonPreviewError('the staged file differs from the validated one');
  }
}
