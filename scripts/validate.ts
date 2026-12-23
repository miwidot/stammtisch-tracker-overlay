/**
 * Validation script for tarkov-data-overlay
 *
 * Validates JSON5 source files against their respective JSON Schema definitions.
 * Uses a schema configuration map for extensibility.
 */

import Ajv from 'ajv';
import JSON5 from 'json5';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  createEndpointCache,
  findDuplicateKeys,
  readFileText,
  sourceSection,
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
  type EndpointCache,
  type GameMode,
  type LocaleOverlay,
  type SchemaValidationResult,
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

type DataCheck = (data: unknown) => string[];

function parseSource(source: string, filePath: string): unknown {
  try {
    return JSON5.parse(source);
  } catch (error) {
    throw new Error(`Failed to parse JSON5 file '${filePath}': ${(error as Error).message}`);
  }
}

function checkSource(
  filePath: string,
  displayPath: string,
  check: DataCheck
): SchemaValidationResult {
  try {
    if (displayPath.endsWith('.json')) {
      return validationResult(displayPath, check(loadJsonFile(filePath)));
    }
    const source = readFileText(filePath);
    const data = parseSource(source, filePath);
    const duplicates = findDuplicateKeys(source).map(
      ({ path, key, count }) =>
        `/${path}: duplicate JSON5 key ${JSON.stringify(key)} (${count} occurrences)`
    );
    return validationResult(displayPath, duplicates.length ? duplicates : check(data));
  } catch (error) {
    return validationResult(displayPath, [(error as Error).message]);
  }
}

function validationResult(file: string, errors: string[]): SchemaValidationResult {
  return errors.length ? { file, valid: false, errors } : { file, valid: true };
}

function schemaErrors(data: unknown, displayPath: string, validators: ValidatorCache): string[] {
  const validator = getValidator(displayPath, validators);
  if (!validator) return ['No schema registered for source file'];

  // Empty plain objects are valid by convention. Arrays, primitives and null still need validation.
  const section = sourceSection(displayPath);
  if (section?.allowEmpty !== false && isRecord(data) && Object.keys(data).length === 0) return [];
  if (!validator(data)) {
    return (
      validator.errors?.map((e) => `${e.instancePath}: ${e.message}`) ?? [
        'Schema validation failed',
      ]
    );
  }
  section?.assert?.(data);
  return [];
}

/** Validate a single file against its schema. */
export function validateFile(
  filePath: string,
  displayPath: string,
  validators: ValidatorCache
): SchemaValidationResult {
  return checkSource(filePath, displayPath, (data) => schemaErrors(data, displayPath, validators));
}

/** Task files whose `traderRequirements` may carry synthetic merge identities. */
const TASK_REQUIREMENT_FILE_PATTERN =
  /^(?:overrides|additions)\/(?:modes\/[^/]+\/)?(?:tasks|tasksAdd)\.json5$/;

/** Compare a synthetic merge identity with the fields it labels. */
function checkSyntheticId(
  taskId: string,
  requirement: Record<string, unknown>,
  id: string,
  path: string,
  errors: string[]
): void {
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
}

/** Duplicate IDs would collapse distinct entries when a consumer patches by ID. */
function traderRequirementErrors(data: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(data)) return errors;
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
      checkSyntheticId(taskId, requirement, id, path, errors);
    });
  }
  return errors;
}

export function validateTraderRequirementIds(
  filePath: string,
  displayPath: string
): SchemaValidationResult {
  return checkSource(filePath, displayPath, traderRequirementErrors);
}

function taskSourceErrors(
  data: unknown,
  displayPath: string,
  validators: ValidatorCache
): string[] {
  const errors = schemaErrors(data, displayPath, validators);
  if (errors.length || !TASK_REQUIREMENT_FILE_PATTERN.test(displayPath)) return errors;
  return traderRequirementErrors(data);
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
  return checkSource(filePath, displayPath, (data) =>
    taskSourceErrors(data, displayPath, validators)
  );
}

// Use the same sources for standalone indexing and the full validation pass.
const LOCAL_LOCALE_SOURCES = new Map<string, LocaleEntityType>([
  ['overrides/tasks.json5', 'tasks'],
  ['additions/tasksAdd.json5', 'tasks'],
  ['overrides/items.json5', 'items'],
  ['additions/itemsAdd.json5', 'items'],
  ['overrides/traders.json5', 'traders'],
  ['overrides/maps.json5', 'maps'],
  ['overrides/modes/regular/prestige.json5', 'prestige'],
  ['additions/storyChapters.json5', 'storyChapters'],
]);
for (const mode of SUPPORTED_GAME_MODES) {
  LOCAL_LOCALE_SOURCES.set(`overrides/modes/${mode}/tasks.json5`, 'tasks');
  LOCAL_LOCALE_SOURCES.set(`additions/modes/${mode}/tasksAdd.json5`, 'tasks');
  LOCAL_LOCALE_SOURCES.set(`overrides/modes/${mode}/maps.json5`, 'maps');
}

function addLocalIds(index: LocaleEntityIdIndex, file: string, data: unknown): void {
  const type = LOCAL_LOCALE_SOURCES.get(file);
  if (!type || !isRecord(data)) return;
  for (const id of Object.keys(data)) index[type].add(id);
}

/** Build the local entity ID set locale overrides are allowed to patch. */
export function buildLocalLocaleEntityIdIndex(root = srcDir): LocaleEntityIdIndex {
  const index = createLocaleEntityIdIndex();
  for (const file of LOCAL_LOCALE_SOURCES.keys()) {
    const filePath = join(root, file);
    if (existsSync(filePath)) addLocalIds(index, file, loadJson5File(filePath));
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

async function fetchJsonData(path: string, cache: EndpointCache): Promise<unknown> {
  const payload = await fetchTarkovEnvelope(path, true, cache);
  if (!isRecord(payload.data) && !Array.isArray(payload.data)) {
    throw new Error(`Invalid json.tarkov.dev response for ${path}: missing data collection`);
  }
  return payload.data;
}

async function fetchModeLocaleIds(
  mode: GameMode,
  cache: EndpointCache
): Promise<LocaleEntityIdIndex> {
  const [tasksData, itemsData, mapsData, tradersData] = await Promise.all([
    fetchJsonData(`${mode}/tasks`, cache),
    fetchJsonData(`${mode}/items`, cache),
    fetchJsonData(`${mode}/maps`, cache),
    fetchJsonData(`${mode}/traders`, cache),
  ]);

  if (!isRecord(tasksData) || !isRecord(itemsData) || !isRecord(mapsData)) {
    throw new Error(`Invalid json.tarkov.dev response while loading ${mode} locale data`);
  }

  const index = createLocaleEntityIdIndex();
  addRecordIds(index.tasks, requireRecordCollection(tasksData, 'tasks', `${mode}/tasks`));
  addRecordIds(index.prestige, tasksData.prestige);
  addRecordIds(index.items, requireRecordCollection(itemsData, 'items', `${mode}/items`));
  addRecordIds(index.maps, requireRecordCollection(mapsData, 'maps', `${mode}/maps`));
  addRecordIds(index.traders, tradersData);
  return index;
}

async function buildTarkovLocaleEntityIdIndex(): Promise<LocaleEntityIdIndex> {
  const cache = createEndpointCache();
  const modes = await Promise.all(
    SUPPORTED_GAME_MODES.map((mode) => fetchModeLocaleIds(mode, cache))
  );
  const index = createLocaleEntityIdIndex();
  for (const ids of modes) mergeLocaleEntityIdIndex(index, ids);
  return index;
}

export async function buildLocaleEntityIdIndex(): Promise<LocaleEntityIdIndex> {
  const index = buildLocalLocaleEntityIdIndex();
  mergeLocaleEntityIdIndex(index, await buildTarkovLocaleEntityIdIndex());
  return index;
}

// Other IDs may be provided exclusively by the upstream catalogs.
function isLocalLocaleId(type: LocaleEntityType, id: string): boolean {
  return type === 'storyChapters' || (type === 'tasks' && id.startsWith('placeholder_'));
}

function localeEntityErrors(data: unknown, index: LocaleEntityIdIndex, offline: boolean): string[] {
  const errors: string[] = [];
  if (!isRecord(data)) return errors;
  for (const type of LOCALE_ENTITY_TYPES) {
    const patches = data[type];
    if (!isRecord(patches)) continue;
    for (const id of Object.keys(patches)) {
      if (offline && !isLocalLocaleId(type, id)) continue;
      if (!index[type].has(id)) {
        errors.push(`/${type}/${id}: locale override references unknown entity ID`);
      }
    }
  }
  return errors;
}

export function validateLocaleEntityIds(
  filePath: string,
  displayPath: string,
  index: LocaleEntityIdIndex,
  offline = false
): SchemaValidationResult {
  return checkSource(filePath, displayPath, (data) => localeEntityErrors(data, index, offline));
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
export async function validateSourceFiles(offline = false): Promise<SchemaValidationResult[]> {
  const validators = initializeValidators();
  const index = offline ? createLocaleEntityIdIndex() : await buildTarkovLocaleEntityIdIndex();
  // Keep the required-file check even when the recursive walk cannot discover it.
  const files = new Set([
    'suppressions/tasks.json5',
    'previews/untar-control.json',
    ...listSourceJson5Files(srcDir),
  ]);
  // Defer locale references until every local ID is known, preserving discovery order.
  const locales = new Map<string, unknown>();
  const results = [...files].map((file) =>
    checkSource(join(srcDir, file), file, (data) => {
      addLocalIds(index, file, data);
      const errors = taskSourceErrors(data, file, validators);
      if (!errors.length && file.startsWith('overrides/locales/')) locales.set(file, data);
      return errors;
    })
  );
  return results.map((result) =>
    locales.has(result.file)
      ? validationResult(result.file, localeEntityErrors(locales.get(result.file), index, offline))
      : result
  );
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

  const offline = process.argv.includes('--offline');
  if (offline) console.log('Offline mode: remote locale entity ID checks skipped.');
  const results = await validateSourceFiles(offline);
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
