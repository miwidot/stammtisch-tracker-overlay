/**
 * Tests for root overlay schema contract
 */

import { describe, it, expect } from './test-support.js';
import Ajv from 'ajv';
import { join } from 'path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  getProjectPaths,
  SOURCE_REGISTRY,
  loadJsonFile,
  SUPPORTED_GAME_MODES,
  SHARED_SCHEMA_FILES,
  type OverlayOutput,
} from '../src/lib/index.js';

import { loadSourceFiles } from '../scripts/build.js';
function buildOverlayFixture(): OverlayOutput {
  return { ...loadSourceFiles(), $meta: { version: 'test', generated: new Date(0).toISOString() } };
}

describe('overlay.schema.json', () => {
  it('rejects overlapping counter groups when loading build sources', () => {
    const root = mkdtempSync(join(tmpdir(), 'overlay-build-'));
    try {
      mkdirSync(join(root, 'additions'));
      const derivation = {
        type: 'taskGroupCompletions',
        groups: [['task-a'], ['task-b', 'task-a']],
      };
      writeFileSync(
        join(root, 'additions', 'progressionCounters.json5'),
        JSON.stringify({ regular: { counter: { derivation } } })
      );
      expect(() => loadSourceFiles(root)).toThrow(/task appears in more than one group/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('includes storyChapters in root properties', () => {
    const { schemasDir } = getProjectPaths();
    const rootSchema = loadJsonFile(join(schemasDir, 'overlay.schema.json')) as {
      properties?: Record<string, unknown>;
    };

    expect(rootSchema.properties).toHaveProperty('storyChapters');
  });

  it('always includes every game mode advertised by tarkov.dev', () => {
    const output = buildOverlayFixture();

    expect(Object.keys(output.modes)).toEqual([...SUPPORTED_GAME_MODES]);
    for (const mode of SUPPORTED_GAME_MODES) {
      expect(output.modes[mode]).toBeDefined();
    }
  });

  it('requires the root modes object', () => {
    const { schemasDir } = getProjectPaths();
    const rootSchema = loadJsonFile(join(schemasDir, 'overlay.schema.json')) as {
      required?: string[];
    };

    expect(rootSchema.required).toContain('modes');
  });

  it.each(['task-override.schema.json', 'task-additions.schema.json'])(
    'requires both references on a story-objective start gate in %s',
    (schemaFile) => {
      const { schemasDir } = getProjectPaths();
      const ajv = new Ajv({ strict: false, $data: true });
      for (const sharedSchemaFile of SHARED_SCHEMA_FILES) {
        ajv.addSchema(loadJsonFile(join(schemasDir, sharedSchemaFile)));
      }
      const validate = ajv.compile(loadJsonFile(join(schemasDir, schemaFile)));
      // Additions describe a whole task, overrides only the patched fields.
      const base =
        schemaFile === 'task-additions.schema.json'
          ? {
              id: 'test',
              name: 'Test',
              wikiLink: 'https://escapefromtarkov.fandom.com/wiki/Test',
              trader: { id: 'trader', name: 'Trader' },
              objectives: [],
            }
          : {};
      const requirement = {
        id: 'overlay.test.boreas',
        type: 'storyObjective',
        storyChapter: { id: 'boreas', name: 'Boreas' },
        objective: { id: 'objective', name: 'Hand over drives' },
      };
      expect(validate({ test: { ...base, otherRequirements: [requirement] } })).toBe(true);
      for (const field of ['storyChapter', 'objective'] as const) {
        const missing = { ...requirement, [field]: undefined };
        expect(validate({ test: { ...base, otherRequirements: [missing] } })).toBe(false);
        const incomplete = { ...requirement, [field]: { id: 'x' } };
        expect(validate({ test: { ...base, otherRequirements: [incomplete] } })).toBe(false);
      }
    }
  );

  it('validates generated overlay output', () => {
    const { schemasDir } = getProjectPaths();
    const ajv = new Ajv({
      allErrors: true,
      strict: false,
      $data: true,
      validateFormats: false,
    });

    const referencedSchemas = new Set([
      ...SHARED_SCHEMA_FILES,
      ...SOURCE_REGISTRY.filter((section) => section.comparison).map(
        (section) => section.schemaFile
      ),
    ]);

    for (const schemaFile of referencedSchemas) {
      const schema = loadJsonFile(join(schemasDir, schemaFile));
      ajv.addSchema(schema as object, schemaFile);
    }

    const rootSchema = loadJsonFile(join(schemasDir, 'overlay.schema.json'));
    const validate = ajv.compile(rootSchema as object);
    const output = buildOverlayFixture();
    const valid = validate(output) as boolean;

    if (!valid) {
      const errors = (validate.errors || [])
        .map((error) => `${error.instancePath || '/'}: ${error.message}`)
        .join('\n');
      throw new Error(`overlay schema validation failed:\n${errors}`);
    }

    expect(valid).toBe(true);
    for (const section of ['items', 'traders', 'hideout']) {
      for (const invalid of [{ invalid: {} }, { '5a0327ba86f77456b9154236': 1 }]) {
        expect(validate({ ...output, [section]: invalid })).toBe(false);
      }
    }
  });
});
