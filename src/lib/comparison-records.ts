type JsonRecord = Record<string, unknown>;
type IdentityRecord = JsonRecord & { id: string };
type Translations = Record<string, string>;

function validationRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateTranslationMap(value: unknown, label: string): Translations {
  if (
    !validationRecord(value) ||
    !Object.values(value).every((entry) => typeof entry === 'string')
  ) {
    throw new Error(`Invalid ${label} translations: expected string translations`);
  }
  return value as Translations;
}

function comparisonRecordId(record: unknown, label: string) {
  if (!validationRecord(record) || typeof record.id !== 'string' || !record.id.trim()) {
    throw new Error(`Invalid ${label} entity IDs`);
  }
  return record.id;
}

function validIdentityRecord(value: unknown): value is IdentityRecord {
  return validationRecord(value) && typeof value.id === 'string' && Boolean(value.id.trim());
}

export function validObjectiveCollection(value: unknown): value is IdentityRecord[] {
  if (!Array.isArray(value)) return false;
  // `every` skips holes, so a sparse list would otherwise pass while missing
  // entries, and could not establish that an objective is absent.
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) return false;
  }
  if (!value.every(validIdentityRecord)) return false;
  const ids = value.map((record) => record.id);
  return new Set(ids).size === ids.length;
}

function validateComparisonIds(
  records: unknown[],
  label: string
): asserts records is IdentityRecord[] {
  const seen = new Set();
  for (const record of records) {
    const id = comparisonRecordId(record, label);
    if (seen.has(id)) throw new Error(`Invalid ${label} entity IDs: duplicate '${id}'`);
    seen.add(id);
  }
}

export function comparisonRecords(
  collection: unknown,
  label: string,
  allowEmpty = false
): IdentityRecord[] {
  if (!validationRecord(collection) && !Array.isArray(collection)) {
    throw new Error(`Invalid ${label} entity collection`);
  }
  const records: unknown[] = Object.values(collection);
  if (!allowEmpty && records.length === 0)
    throw new Error(`Invalid ${label} entity IDs: empty collection`);
  validateComparisonIds(records, label);
  return records;
}

function translateComparisonRecord(
  value: JsonRecord,
  translations: Translations,
  identity?: unknown
): JsonRecord {
  const recordId = value.id ?? identity;
  const result: JsonRecord = Object.create(null);
  for (const [key, entry] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
    const translated = translateComparisonValues(entry, translations, recordId);
    if (translated !== undefined) result[key] = translated;
  }
  return result;
}

export function translateComparisonValues(
  value: unknown,
  translations: Translations,
  identity?: unknown
): unknown {
  if (Array.isArray(value))
    return value.map((entry) => translateComparisonValues(entry, translations, identity));
  if (validationRecord(value)) return translateComparisonRecord(value, translations, identity);
  if (typeof value !== 'string') return value;
  return translateComparisonString(value, translations, identity);
}

function isUnresolvedComparisonKey(value: string, translations: Translations, identity: unknown) {
  const match = /^([^\s]+) (?:Name|ShortName|Description)$/.exec(value.trim());
  if (!match) return false;
  return match[1] === identity || Object.hasOwn(translations, value.trim());
}

function translateComparisonString(value: string, translations: Translations, identity: unknown) {
  const translated = Object.hasOwn(translations, value) ? translations[value] : value;
  return isUnresolvedComparisonKey(translated, translations, identity) ? undefined : translated;
}

function usableDictionaryId(key: string, name: string, translations: Translations) {
  const match = /^([a-f0-9]{24}) Name$/.exec(key);
  if (!match || !name.trim()) return undefined;
  return isUnresolvedComparisonKey(name, translations, match[1]) ? undefined : match[1];
}

function usableItemText(value: unknown) {
  return typeof value === 'string' && Boolean(value.trim());
}

function fillItemText(
  result: JsonRecord,
  id: string,
  field: string,
  suffix: string,
  translations: Translations
) {
  if (usableItemText(result[field])) return;
  const key = `${id} ${suffix}`;
  if (!Object.hasOwn(translations, key)) return;
  const text = translateComparisonString(key, translations, id);
  if (usableItemText(text)) result[field] = text;
}

function enrichItemRecord(record: IdentityRecord, translations: Translations) {
  const result = translateComparisonRecord(record, translations);
  for (const [field, suffix] of [
    ['name', 'Name'],
    ['shortName', 'ShortName'],
    ['description', 'Description'],
  ]) {
    fillItemText(result, record.id, field, suffix, translations);
  }
  return result;
}

function dictionaryItemId(
  key: string,
  name: string,
  translations: Translations,
  taskIds: Set<string>
) {
  const id = usableDictionaryId(key, name, translations);
  return id !== undefined && taskIds.has(id) ? undefined : id;
}

function addDictionaryItems(
  index: Map<string, JsonRecord>,
  translations: Translations,
  taskIds: Set<string>
) {
  for (const [key, name] of Object.entries(translations)) {
    const id = dictionaryItemId(key, name, translations, taskIds);
    if (id && !index.has(id)) index.set(id, enrichItemRecord({ id, name }, translations));
  }
}

export function buildItemComparisonIndex(
  itemsData: unknown,
  tasksData: unknown,
  itemsEn: unknown,
  tasksEn: unknown
): Map<string, JsonRecord> {
  const itemDictionary = validateTranslationMap(itemsEn, 'items_en');
  const taskDictionary = validateTranslationMap(tasksEn, 'tasks_en');
  const itemsPayload = itemsData as JsonRecord | undefined;
  const tasksPayload = tasksData as JsonRecord | undefined;
  const items = comparisonRecords(itemsPayload?.items, 'items');
  const quests = comparisonRecords(tasksPayload?.questItems, 'tasks questItems', true);
  const taskIds = new Set(
    comparisonRecords(tasksPayload?.tasks ?? {}, 'tasks', true).map((record) => record.id)
  );
  const questTranslations = { ...itemDictionary, ...taskDictionary };
  const itemTranslations = { ...taskDictionary, ...itemDictionary };
  const index = new Map<string, JsonRecord>();
  for (const record of quests) index.set(record.id, enrichItemRecord(record, questTranslations));
  for (const record of items) index.set(record.id, enrichItemRecord(record, itemTranslations));
  addDictionaryItems(index, itemTranslations, taskIds);
  return index;
}
