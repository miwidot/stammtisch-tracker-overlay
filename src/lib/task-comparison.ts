import type { TaskData } from './types.js';

type RecordData = Record<string, unknown>;

/** Comparison evidence may lack text even when display records provide fallback strings. */
export type ComparisonValue<T> =
  T extends Array<infer Entry>
    ? Array<ComparisonValue<Entry>>
    : T extends object
      ? {
          [Field in keyof T]: Field extends 'name' | 'shortName' | 'description'
            ? T[Field] | undefined
            : T[Field] extends object
              ? ComparisonValue<T[Field]> | undefined
              : ComparisonValue<T[Field]>;
        }
      : T;

export type ComparisonTaskData = ComparisonValue<TaskData>;

export interface TaskComparisonContext {
  tasksById: Map<string, RecordData>;
  itemsById: Map<string, RecordData>;
  questItemsById: Map<string, RecordData>;
  mapsById: Map<string, RecordData>;
  tradersById: Map<string, RecordData>;
  prestigeById: Map<string, RecordData>;
  tasksEn: Record<string, string>;
  itemsEn: Record<string, string>;
  mapsEn: Record<string, string>;
  tradersEn: Record<string, string>;
}

const snapshots = new WeakMap<ComparisonTaskData, ComparisonTaskData>();
const contexts = new WeakMap<TaskComparisonContext, TextSources>();
const REFERENCE_KINDS = {
  taskRequirements: 'requirement',
  traderRequirements: 'requirement',
  taskRequirementGroups: 'requirementGroups',
  objectives: 'objective',
  task: 'task',
  requiredPrestige: 'prestige',
  trader: 'trader',
  traders: 'trader',
  traderUnlock: 'trader',
  traderDialogueUnlock: 'trader',
  map: 'map',
  maps: 'map',
  locationUnlock: 'map',
  item: 'item',
  items: 'item',
  markerItem: 'item',
  questItem: 'item',
  useAny: 'item',
  containsAll: 'item',
  usingWeapon: 'item',
  usingWeaponMods: 'item',
  requiredKeys: 'item',
  wearing: 'item',
  notWearing: 'item',
  keys: 'item',
} as const;

type TextSources = ReturnType<typeof createTextSources>;
type ReferenceKind = (typeof REFERENCE_KINDS)[keyof typeof REFERENCE_KINDS] | 'data';

function hasTextSource(kind: ReferenceKind, sources: TextSources): kind is keyof TextSources {
  return Object.hasOwn(sources, kind);
}

function record(value: unknown): RecordData | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordData)
    : undefined;
}

function source(
  records: Map<string, RecordData>,
  translations: Record<string, string>,
  fields = ['name']
) {
  return { records, translations, fields };
}

function createTextSources(context: TaskComparisonContext) {
  return {
    task: source(context.tasksById, context.tasksEn),
    objective: source(new Map(), context.tasksEn, ['description']),
    item: source(
      new Map([...context.questItemsById, ...context.itemsById]),
      { ...context.tasksEn, ...context.itemsEn },
      ['name', 'shortName']
    ),
    map: source(context.mapsById, context.mapsEn),
    trader: source(context.tradersById, context.tradersEn),
    prestige: source(context.prestigeById, context.tasksEn),
  };
}

function textSources(context: TaskComparisonContext): TextSources {
  const cached = contexts.get(context);
  if (cached) return cached;
  const sources = createTextSources(context);
  contexts.set(context, sources);
  return sources;
}

export function comparisonTranslation(
  key: unknown,
  translations: Record<string, string>
): string | undefined {
  if (typeof key !== 'string' || !Object.hasOwn(translations, key)) return undefined;
  const value = translations[key];
  return usableTranslation(value, key);
}

function usableTranslation(value: unknown, key: string) {
  if (typeof value !== 'string') return undefined;
  if (!value.trim() || value === key) return undefined;
  return value;
}

function rawRecord(value: RecordData, raw: unknown, records: Map<string, RecordData>) {
  const known = typeof value.id === 'string' ? records.get(value.id) : undefined;
  if (known) return known;
  const inline = record(raw);
  return inline && inline.id === value.id ? inline : undefined;
}

function resolveTexts(value: RecordData, raw: unknown, kind: ReferenceKind, sources: TextSources) {
  if (!hasTextSource(kind, sources)) return;
  const textSource = sources[kind];
  const original = rawRecord(value, raw, textSource.records);
  for (const field of textSource.fields) {
    value[field] = comparisonTranslation(original?.[field], textSource.translations);
  }
}

function rawChild(raw: unknown, key: string) {
  const original = record(raw);
  return original && Object.hasOwn(original, key) ? original[key] : undefined;
}

function rawEntry(raw: unknown, index: number): unknown {
  return Array.isArray(raw) ? raw[index] : undefined;
}

function referenceId(value: unknown) {
  const id = typeof value === 'string' ? value : record(value)?.id;
  return typeof id === 'string' && id.length > 0;
}

/** Reference matrices and unlock rewards deliberately accept singleton references. */
function rawArray(raw: unknown, kind: ReferenceKind, sources: TextSources): unknown[] | undefined {
  if (Array.isArray(raw)) return raw;
  return hasTextSource(kind, sources) && referenceId(raw) ? [raw] : undefined;
}

/** A filtered collection cannot prove either membership or an explicit empty value. */
function arrayMemberKind(kind: ReferenceKind) {
  return kind === 'requirementGroups' ? 'requirement' : kind;
}

function cloneArray(
  value: unknown[],
  raw: unknown,
  kind: ReferenceKind,
  sources: TextSources
): unknown[] | undefined {
  const original = rawArray(raw, kind, sources);
  if (!original || original.length !== value.length) return undefined;
  const entries = value.map((entry, index) =>
    clone(entry, rawEntry(original, index), arrayMemberKind(kind), sources)
  );
  return comparableEntries(entries, kind) ? entries : undefined;
}

function nonemptyGroup(value: unknown) {
  return Array.isArray(value) && value.length > 0;
}

function comparableEntries(entries: unknown[], kind: ReferenceKind) {
  if (kind === 'requirement') return entries.every((entry) => Boolean(record(entry)));
  if (kind === 'requirementGroups') return entries.every(nonemptyGroup);
  return entries.every((entry) => entry !== undefined);
}

function comparableRecord(
  value: RecordData,
  raw: unknown,
  kind: ReferenceKind,
  sources: TextSources
) {
  if (!hasTextSource(kind, sources)) return Boolean(record(raw));
  if (Object.hasOwn(value, 'id')) return referenceId(raw);
  return Boolean(record(raw));
}

function referenceKind(key: string): ReferenceKind {
  return Object.hasOwn(REFERENCE_KINDS, key)
    ? REFERENCE_KINDS[key as keyof typeof REFERENCE_KINDS]
    : 'data';
}

function cloneRecord(
  value: RecordData,
  raw: unknown,
  kind: ReferenceKind,
  sources: TextSources
): RecordData {
  const result = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      clone(entry, rawChild(raw, key), referenceKind(key), sources),
    ])
  );
  resolveTexts(result, raw, kind, sources);
  return result;
}

function clone(value: unknown, raw: unknown, kind: ReferenceKind, sources: TextSources): unknown {
  if (Array.isArray(value)) return cloneArray(value, raw, kind, sources);
  const normalized = record(value);
  if (!normalized) return value;
  return comparableRecord(normalized, raw, kind, sources)
    ? cloneRecord(normalized, raw, kind, sources)
    : undefined;
}

/** Register evidence alongside an adapted task without adding serialized fields. */
export function registerTaskComparison(
  task: TaskData,
  raw: RecordData,
  context: TaskComparisonContext
): void {
  snapshots.set(task, clone(task, raw, 'task', textSources(context)) as ComparisonTaskData);
}

/** Display fallbacks remain on the task; absent dictionary text is unavailable here. */
export function comparisonTask(task: ComparisonTaskData): ComparisonTaskData {
  return snapshots.get(task) ?? task;
}
