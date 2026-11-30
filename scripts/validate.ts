/**
 * Validation script for tarkov-data-overlay
 *
 * Validates JSON5 source files against their respective JSON Schema definitions.
 * Uses a schema configuration map for extensibility.
 */

import Ajv from 'ajv';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { assertStoryObjectiveParents } from '../src/lib/story-objective-parents.js';
import { assertTaskIdAliases } from '../src/lib/task-id-aliases.js';
import type { TaskIdAliases } from '../src/lib/types.js';
import {
  assertDisjointCounterGroups,
  isDirectExecution,
  getProjectPaths,
  loadJson5File,
  loadJsonFile,
  fetchTarkovEnvelope,
  SCHEMA_CONFIGS,
  SHARED_SCHEMA_FILES,
  SUPPORTED_GAME_MODES,
  SYNTHETIC_REQUIREMENT_ID_PREFIX,
  icons,
  type LocaleOverlay,
  type ProgressionCounterRegistry,
  type SchemaValidationResult,
  type StoryChapter,
} from '../src/lib/index.js';

const { srcDir, schemasDir } = getProjectPaths();

/** Compiled schema validators cache */
type ValidatorCache = Map<string, ReturnType<Ajv['compile']>>;

type LocaleEntityType = keyof LocaleOverlay;

export type LocaleEntityIdIndex = Record<LocaleEntityType, Set<string>>;

const LOCALE_ENTITY_TYPES: LocaleEntityType[] = [
  'tasks',
  'items',
  'traders',
  'maps',
  'prestige',
  'storyChapters',
];

function createLocaleEntityIdIndex(): LocaleEntityIdIndex {
  return Object.fromEntries(
    LOCALE_ENTITY_TYPES.map((type) => [type, new Set<string>()])
  ) as LocaleEntityIdIndex;
}

function mergeLocaleEntityIdIndex(
  target: LocaleEntityIdIndex,
  source: Partial<Record<LocaleEntityType, Iterable<string>>>
): void {
  for (const type of LOCALE_ENTITY_TYPES) {
    for (const id of source[type] ?? []) target[type].add(id);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function initializeAjv(): Ajv {
  const ajv = new Ajv({ allErrors: true, strict: false, $data: true });
  ajv.addFormat('uri', {
    type: 'string',
    validate: (value: string) => {
      if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
      try {
        new URL(value);
        return true;
      } catch {
        return false;
      }
    },
  });
  return ajv;
}

/**
 * Initialize AJV and compile schemas
 */
export function initializeValidators(): ValidatorCache {
  const ajv = initializeAjv();
  const cache: ValidatorCache = new Map();
  const schemaCache = new Map<string, ReturnType<Ajv['compile']>>();

  for (const schemaFile of SHARED_SCHEMA_FILES) {
    ajv.addSchema(loadJsonFile(join(schemasDir, schemaFile)) as object, schemaFile);
  }

  for (const config of SCHEMA_CONFIGS) {
    let validator = schemaCache.get(config.schemaFile);
    if (!validator) {
      const schema = loadJsonFile(join(schemasDir, config.schemaFile));
      validator = ajv.compile(schema as object);
      schemaCache.set(config.schemaFile, validator);
    }
    cache.set(config.pattern, validator);
  }

  return cache;
}

/**
 * Get the validator for a given filename
 *
 * Matches exact patterns first, then directory wildcards like
 * `overrides/locales/*.json5` (used for per-locale files whose names are
 * not known ahead of time).
 */
export function getValidator(
  relativePath: string,
  validators: ValidatorCache
): ReturnType<Ajv['compile']> | null {
  const exact = validators.get(relativePath);
  if (exact) return exact;

  const separatorIndex = relativePath.lastIndexOf('/');
  if (separatorIndex === -1) return null;

  const wildcardPattern = `${relativePath.slice(0, separatorIndex)}/*.json5`;
  return validators.get(wildcardPattern) ?? null;
}

/**
 * Validate a single file against its schema
 */
export function validateFile(
  filePath: string,
  displayPath: string,
  validators: ValidatorCache
): SchemaValidationResult {
  try {
    const data = displayPath.endsWith('.json') ? loadJsonFile(filePath) : loadJson5File(filePath);

    const validator = getValidator(displayPath, validators);
    // Unknown source data must not receive the same success result as checked data.
    if (!validator) {
      return { file: displayPath, valid: false, errors: ['No schema registered for source file'] };
    }

    // Skip empty plain objects - they're valid by convention.
    // Arrays/primitives/null should still be validated against schema.
    if (
      displayPath.endsWith('.json5') &&
      displayPath !== 'additions/taskIdAliases.json5' &&
      isRecord(data) &&
      Object.keys(data).length === 0
    ) {
      return { file: displayPath, valid: true };
    }

    const valid = validator(data) as boolean;
    const errors = valid
      ? undefined
      : validator.errors?.map((e) => `${e.instancePath}: ${e.message}`);

    if (valid && displayPath === 'additions/storyChapters.json5') {
      assertStoryObjectiveParents(data as Record<string, StoryChapter>);
    }
    if (valid && displayPath === 'additions/progressionCounters.json5') {
      assertDisjointCounterGroups(data as ProgressionCounterRegistry);
    }
    if (valid && displayPath === 'additions/taskIdAliases.json5') {
      assertTaskIdAliases(data as unknown as TaskIdAliases);
    }

    return { file: displayPath, valid, errors };
  } catch (error) {
    return {
      file: displayPath,
      valid: false,
      errors: [(error as Error).message],
    };
  }
}

/** Task files whose `traderRequirements` may carry synthetic merge identities. */
const TASK_REQUIREMENT_FILE_PATTERN =
  /^(?:overrides|additions)\/(?:modes\/[^/]+\/)?(?:tasks|tasksAdd)\.json5$/;

/**
 * Cross-check synthetic trader-requirement ids against the entry they identify.
 *
 * The schema pattern proves a synthetic id's *shape*
 * (`overlay.<taskId>.<traderId>.<type>.<method>.<value>`); this proves its
 * *content*. The id is only a stable merge identity if it is derived from the
 * requirement it labels - an id that encodes `level.>=.2` next to
 * `requirementType: 'reputation'` would silently change identity the next time
 * it is regenerated from the fields, turning a consumer's patch into an append.
 * Duplicate ids within one task are rejected for the same reason: patch-by-id
 * would collapse them into a single requirement.
 */
export function validateTraderRequirementIds(
  filePath: string,
  displayPath: string
): SchemaValidationResult {
  try {
    const data = loadJson5File(filePath);
    if (!isRecord(data)) return { file: displayPath, valid: true };

    const errors: string[] = [];

    for (const [taskId, task] of Object.entries(data)) {
      if (!isRecord(task) || !Array.isArray(task.traderRequirements)) continue;

      const seen = new Set<string>();
      task.traderRequirements.forEach((requirement, index) => {
        if (!isRecord(requirement) || typeof requirement.id !== 'string') return;
        const { id } = requirement;
        const path = `/${taskId}/traderRequirements/${index}/id`;

        if (seen.has(id)) {
          errors.push(`${path}: duplicate requirement id '${id}' within the same task`);
        }
        seen.add(id);

        if (!id.startsWith(SYNTHETIC_REQUIREMENT_ID_PREFIX)) return;

        // Remove the prefix before decoding fields. `value` is the last field
        // and may itself contain a '.' (decimals).
        const encodedFields = id.slice(SYNTHETIC_REQUIREMENT_ID_PREFIX.length);
        const [encodedTaskId, encodedTraderId, encodedType, encodedMethod, ...valueParts] =
          encodedFields.split('.');
        if (
          valueParts.length >= 3 &&
          valueParts.at(-2) === 'occurrence' &&
          /^\d+$/.test(valueParts.at(-1) ?? '')
        ) {
          valueParts.splice(-2);
        }
        const encodedValue = valueParts.join('.');
        const traderId = isRecord(requirement.trader) ? requirement.trader.id : undefined;

        const mismatches: Array<[string, unknown, string]> = [
          ['task id', taskId, encodedTaskId],
          ['trader.id', traderId, encodedTraderId],
          ['requirementType', requirement.requirementType, encodedType],
          ['compareMethod', requirement.compareMethod, encodedMethod],
          ['value', requirement.value, encodedValue],
        ];

        for (const [field, actual, encoded] of mismatches) {
          if (String(actual) !== encoded) {
            errors.push(
              `${path}: synthetic id encodes ${field} '${encoded}' but the entry declares '${String(actual)}'`
            );
          }
        }
      });
    }

    return {
      file: displayPath,
      valid: errors.length === 0,
      errors: errors.length ? errors : undefined,
    };
  } catch (error) {
    return {
      file: displayPath,
      valid: false,
      errors: [(error as Error).message],
    };
  }
}

/**
 * Validate a task source file against its schema, then cross-check the
 * merge identities its trader requirements declare.
 */
export function validateTaskSourceFile(
  filePath: string,
  displayPath: string,
  validators: ValidatorCache
): SchemaValidationResult {
  const result = validateFile(filePath, displayPath, validators);
  if (!result.valid || !TASK_REQUIREMENT_FILE_PATTERN.test(displayPath)) return result;

  const idResult = validateTraderRequirementIds(filePath, displayPath);
  return idResult.valid ? result : idResult;
}

function addJson5Keys(index: Set<string>, relPath: string, root = srcDir): void {
  const filePath = join(root, relPath);
  if (!existsSync(filePath)) return;
  const data = loadJson5File(filePath);
  if (isRecord(data)) {
    for (const id of Object.keys(data)) index.add(id);
  }
}

/** Build the local entity ID set locale overrides are allowed to patch. */
export function buildLocalLocaleEntityIdIndex(root = srcDir): LocaleEntityIdIndex {
  const index = createLocaleEntityIdIndex();

  addJson5Keys(index.tasks, 'overrides/tasks.json5', root);
  addJson5Keys(index.tasks, 'additions/tasksAdd.json5', root);
  addJson5Keys(index.items, 'overrides/items.json5', root);
  addJson5Keys(index.items, 'additions/itemsAdd.json5', root);
  addJson5Keys(index.traders, 'overrides/traders.json5', root);
  addJson5Keys(index.maps, 'overrides/maps.json5', root);
  addJson5Keys(index.prestige, 'overrides/modes/regular/prestige.json5', root);
  addJson5Keys(index.storyChapters, 'additions/storyChapters.json5', root);

  for (const mode of SUPPORTED_GAME_MODES) {
    addJson5Keys(index.tasks, `overrides/modes/${mode}/tasks.json5`, root);
    addJson5Keys(index.tasks, `additions/modes/${mode}/tasksAdd.json5`, root);
    addJson5Keys(index.maps, `overrides/modes/${mode}/maps.json5`, root);
  }

  return index;
}

function addRecordIds(index: Set<string>, value: unknown): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isRecord(entry) && typeof entry.id === 'string') index.add(entry.id);
    }
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    index.add(key);
    if (isRecord(entry) && typeof entry.id === 'string') index.add(entry.id);
  }
}

type RecordCollection = Record<string, unknown> | unknown[];

function requireRecordCollection(
  data: Record<string, unknown>,
  key: string,
  path: string
): RecordCollection {
  const collection = data[key];
  if (!isRecord(collection) && !Array.isArray(collection)) {
    throw new Error(`Invalid json.tarkov.dev response for ${path}: missing data.${key} collection`);
  }
  return collection;
}

async function fetchJsonData(path: string): Promise<unknown> {
  const payload = await fetchTarkovEnvelope(path);
  if (!isRecord(payload.data) && !Array.isArray(payload.data)) {
    throw new Error(`Invalid json.tarkov.dev response for ${path}: missing data collection`);
  }
  return payload.data;
}

async function buildTarkovLocaleEntityIdIndex(): Promise<LocaleEntityIdIndex> {
  const index = createLocaleEntityIdIndex();

  for (const mode of SUPPORTED_GAME_MODES) {
    const [tasksData, itemsData, mapsData, tradersData] = await Promise.all([
      fetchJsonData(`${mode}/tasks`),
      fetchJsonData(`${mode}/items`),
      fetchJsonData(`${mode}/maps`),
      fetchJsonData(`${mode}/traders`),
    ]);

    if (!isRecord(tasksData) || !isRecord(itemsData) || !isRecord(mapsData)) {
      throw new Error(`Invalid json.tarkov.dev response while loading ${mode} locale data`);
    }

    addRecordIds(index.tasks, requireRecordCollection(tasksData, 'tasks', `${mode}/tasks`));
    addRecordIds(index.prestige, tasksData.prestige);
    addRecordIds(index.items, requireRecordCollection(itemsData, 'items', `${mode}/items`));
    addRecordIds(index.maps, requireRecordCollection(mapsData, 'maps', `${mode}/maps`));
    addRecordIds(index.traders, tradersData);
  }

  return index;
}

export async function buildLocaleEntityIdIndex(): Promise<LocaleEntityIdIndex> {
  const index = buildLocalLocaleEntityIdIndex();
  mergeLocaleEntityIdIndex(index, await buildTarkovLocaleEntityIdIndex());
  return index;
}

export function validateLocaleEntityIds(
  filePath: string,
  displayPath: string,
  index: LocaleEntityIdIndex
): SchemaValidationResult {
  try {
    const data = loadJson5File<LocaleOverlay>(filePath);
    if (!isRecord(data)) return { file: displayPath, valid: true };

    const errors: string[] = [];
    for (const type of LOCALE_ENTITY_TYPES) {
      const patches = data[type];
      if (!isRecord(patches)) continue;
      for (const id of Object.keys(patches)) {
        if (!index[type].has(id)) {
          errors.push(`/${type}/${id}: locale override references unknown entity ID`);
        }
      }
    }

    return {
      file: displayPath,
      valid: errors.length === 0,
      errors: errors.length ? errors : undefined,
    };
  } catch (error) {
    return {
      file: displayPath,
      valid: false,
      errors: [(error as Error).message],
    };
  }
}

function* listSourceJson5Files(directory: string, prefix = ''): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      yield* listSourceJson5Files(join(directory, entry.name), `${relativePath}/`);
    } else if (entry.name.endsWith('.json5')) {
      yield relativePath;
    }
  }
}

/**
 * Validate all source files
 */
export async function validateSourceFiles(): Promise<SchemaValidationResult[]> {
  const validators = initializeValidators();
  const localeIdIndex = await buildLocaleEntityIdIndex();
  // Keep the required-file check even when the recursive walk cannot discover it.
  const files = new Set([
    'suppressions/tasks.json5',
    'previews/untar-control.json',
    ...listSourceJson5Files(srcDir),
  ]);
  return [...files].map((relativePath) => {
    const filePath = join(srcDir, relativePath);
    const result = validateTaskSourceFile(filePath, relativePath, validators);
    return result.valid && relativePath.startsWith('overrides/locales/')
      ? validateLocaleEntityIds(filePath, relativePath, localeIdIndex)
      : result;
  });
}

/**
 * Print validation results
 */
export function printResults(results: SchemaValidationResult[]): boolean {
  let hasErrors = false;

  for (const result of results) {
    if (result.valid) {
      console.log(`${result.file} : ${icons.checkmark}`);
    } else {
      console.log(`${result.file} : ${icons.error}`);
      for (const error of result.errors || []) {
        console.log(`   ${error}`);
      }
      hasErrors = true;
    }
  }

  return hasErrors;
}

/**
 * Main entry point
 */
export async function main(): Promise<void> {
  console.log('Validating source files...\n');

  const results = await validateSourceFiles();
  const hasErrors = printResults(results);

  console.log('');

  if (hasErrors) {
    console.log('Validation failed!');
    process.exit(1);
  } else {
    console.log('All files valid!');
  }
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
