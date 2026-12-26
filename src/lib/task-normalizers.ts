import type { TaskComparisonContext as TaskContext } from './task-comparison.js';

type JsonRecord = Record<string, unknown>;

type EndpointCache<T> = Map<string, Promise<T>>;

type RecordCheck = (value: unknown) => value is JsonRecord;
type Compact = (value: JsonRecord) => JsonRecord;
type RefResolver<TContext> = (value: unknown, context: TContext) => unknown;
type NamedReference = { id: string; name: string };

interface RewardHelpers<TContext> {
  isRecord: RecordCheck;
  compact: Compact;
  resolveItemRef: RefResolver<TContext>;
  resolveTraderRef: RefResolver<TContext>;
  resolveMapRef?: RefResolver<TContext>;
}

interface ContextHelpers<TEnvelope, TMode> {
  fetchEnvelope: (cache: EndpointCache<TEnvelope>, path: string) => Promise<TEnvelope>;
  fetchTranslations: (
    cache: EndpointCache<TEnvelope>,
    mode: TMode,
    endpoint: string
  ) => Promise<Record<string, string>>;
  isRecord: RecordCheck;
  toLookup: (value: unknown, label: string) => Map<string, JsonRecord>;
}

interface NormalizerHelpers {
  isRecord: RecordCheck;
  compact: Compact;
  stringId: (value: unknown) => string | undefined;
  translate: (map: Record<string, string>, key: unknown) => string | undefined;
}

export function resolveReferenceMatrix<T>(
  value: unknown,
  resolveReference: (value: unknown) => T | undefined
): T[][] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .map((group) => {
      const list = Array.isArray(group) ? group : [group];
      return list.map(resolveReference).filter((entry): entry is T => Boolean(entry));
    })
    .filter((group) => group.length > 0);
}

export function normalizeRequiredPrestige(
  id: string | undefined,
  name: string | undefined,
  raw: JsonRecord | undefined
): { id?: string; name: string; prestigeLevel: number } | undefined {
  const prestigeLevel =
    raw && typeof raw.prestigeLevel === 'number' && Number.isFinite(raw.prestigeLevel)
      ? raw.prestigeLevel
      : -1;
  if (id === undefined) {
    // Additions and some upstream payloads may provide the complete inline
    // requirement without a separate prestige ID.
    return typeof name === 'string' && prestigeLevel >= 0
      ? { name, prestigeLevel }
      : { name: 'Unknown prestige requirement', prestigeLevel: -1 };
  }
  if (id.length === 0) {
    return { id, name: 'Unknown prestige requirement', prestigeLevel: -1 };
  }
  return { id, name: typeof name === 'string' ? name : id, prestigeLevel };
}

/** Require an endpoint collection before indexing it. */
function requireCollection(value: unknown, path: string, isRecord: RecordCheck) {
  if (!Array.isArray(value) && !isRecord(value)) {
    throw new Error(`Invalid json.tarkov.dev response for ${path}: expected a collection`);
  }
  return value;
}

/** Map endpoint arrays densely so malformed or sparse entries stay visible. */
export function mapOptionalArray<T>(
  value: unknown,
  mapper: (entry: unknown) => T | undefined
): Array<T | null> | undefined {
  if (value === undefined) return undefined;
  const entries = Array.isArray(value)
    ? Array.from({ length: value.length }, (_, index) => value[index])
    : [value];
  return entries.map((entry) => mapper(entry) ?? null);
}

/** Preserve unresolved dialogue trader references for fail-closed evaluation. */
export function resolveDialogueTraderRefs<TContext>(
  value: unknown,
  context: TContext,
  resolveTraderRef: (value: unknown, context: TContext) => { id: string; name?: string } | undefined
): NamedReference[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return Array.from({ length: value.length }, (_, index) => {
    const resolved = resolveTraderRef(value[index], context);
    return resolved && typeof resolved.name === 'string'
      ? (resolved as NamedReference)
      : { id: '', name: 'Unknown trader' };
  });
}

export function adaptReward<T, TContext>(
  raw: unknown,
  context: TContext,
  helpers: RewardHelpers<TContext>
): T | undefined {
  const { isRecord, compact, resolveItemRef, resolveTraderRef, resolveMapRef } = helpers;
  const resolveNamedReference = (
    value: unknown,
    resolveReference: RefResolver<TContext>,
    fallbackName: string
  ) => {
    const resolved = resolveReference(value, context);
    if (!isRecord(resolved) || typeof resolved.id !== 'string' || resolved.id.length === 0) {
      return undefined;
    }
    return {
      id: resolved.id,
      name:
        typeof resolved.name === 'string' && resolved.name.length > 0
          ? resolved.name
          : fallbackName,
    };
  };
  const adaptTraderUnlocks = (value: unknown) => {
    if (value === undefined || value === null) return undefined;
    const entries = Array.isArray(value) ? value : [value];
    return entries
      .map((entry) => resolveNamedReference(entry, resolveTraderRef, 'Unknown trader'))
      .filter((entry) => entry !== undefined);
  };
  const adaptLocationUnlocks = (value: unknown) => {
    if (value === undefined || value === null) return undefined;
    if (typeof resolveMapRef !== 'function') return value;
    const entries = Array.isArray(value) ? value : [value];
    return entries
      .map((entry) => resolveNamedReference(entry, resolveMapRef, 'Unknown map'))
      .filter((entry) => entry !== undefined);
  };
  if (!isRecord(raw)) return undefined;
  return compact({
    ...raw,
    items: Array.isArray(raw.items)
      ? raw.items
          .filter(isRecord)
          .map((entry) => compact({ ...entry, item: resolveItemRef(entry.item, context) }))
      : undefined,
    traderStanding: Array.isArray(raw.traderStanding)
      ? raw.traderStanding
          .filter(isRecord)
          .map((entry) => compact({ ...entry, trader: resolveTraderRef(entry.trader, context) }))
      : undefined,
    offerUnlock: Array.isArray(raw.offerUnlock)
      ? raw.offerUnlock.filter(isRecord).map((entry) =>
          compact({
            ...entry,
            trader: resolveTraderRef(entry.trader, context),
            item: resolveItemRef(entry.item, context),
          })
        )
      : undefined,
    traderUnlock: adaptTraderUnlocks(raw.traderUnlock),
    traderDialogueUnlock: adaptTraderUnlocks(raw.traderDialogueUnlock),
    locationUnlock: adaptLocationUnlocks(raw.locationUnlock),
  }) as T;
}

export async function buildTaskContext<TEnvelope extends { data: unknown }, TMode extends string>(
  cache: EndpointCache<TEnvelope>,
  mode: TMode,
  tasksData: JsonRecord,
  helpers: ContextHelpers<TEnvelope, TMode>
): Promise<TaskContext> {
  const { fetchEnvelope, fetchTranslations, isRecord, toLookup } = helpers;
  const [itemsEnvelope, mapsEnvelope, tradersEnvelope, itemsEn, tasksEn, mapsEn, tradersEn] =
    await Promise.all([
      fetchEnvelope(cache, `${mode}/items`),
      fetchEnvelope(cache, `${mode}/maps`),
      fetchEnvelope(cache, `${mode}/traders`),
      fetchTranslations(cache, mode, 'items'),
      fetchTranslations(cache, mode, 'tasks'),
      fetchTranslations(cache, mode, 'maps'),
      fetchTranslations(cache, mode, 'traders'),
    ]);

  const itemsData = isRecord(itemsEnvelope.data) ? itemsEnvelope.data : undefined;
  const mapsData = isRecord(mapsEnvelope.data) ? mapsEnvelope.data : undefined;
  const tradersData = tradersEnvelope.data;
  if (!itemsData || !mapsData || (!isRecord(tradersData) && !Array.isArray(tradersData))) {
    throw new Error(`Invalid json.tarkov.dev response while loading ${mode} task context`);
  }

  return {
    itemsById: toLookup(
      requireCollection(itemsData.items, `${mode}/items data.items`, isRecord),
      `${mode}/items`
    ),
    questItemsById: toLookup(tasksData.questItems, `${mode}/tasks questItems`),
    tasksById: toLookup(
      requireCollection(tasksData.tasks, `${mode}/tasks data.tasks`, isRecord),
      `${mode}/tasks`
    ),
    mapsById: toLookup(
      requireCollection(mapsData.maps, `${mode}/maps data.maps`, isRecord),
      `${mode}/maps`
    ),
    tradersById: toLookup(
      requireCollection(tradersData, `${mode}/traders data`, isRecord),
      `${mode}/traders`
    ),
    prestigeById: toLookup(tasksData.prestige, `${mode}/tasks prestige`),
    itemsEn,
    tasksEn,
    mapsEn,
    tradersEn,
  };
}

/** Shared reference, objective and reward normalization; transports keep their own policies. */
export function createTaskNormalizers(helpers: NormalizerHelpers) {
  const { isRecord, compact, stringId, translate } = helpers;
  function resolveItemRecord(
    id: string | undefined,
    inline: JsonRecord | undefined,
    ctx: TaskContext
  ) {
    return (id ? (ctx.itemsById.get(id) ?? ctx.questItemsById.get(id)) : undefined) ?? inline;
  }
  function resolveItemField(
    field: string,
    raw: JsonRecord | undefined,
    inline: JsonRecord | undefined,
    ctx: TaskContext
  ) {
    return (
      translate(ctx.itemsEn, raw && raw[field]) ??
      (inline && typeof inline[field] === 'string' ? inline[field] : undefined)
    );
  }
  function resolveItemRef(value: unknown, ctx: TaskContext) {
    const id = stringId(value);
    const inline = isRecord(value) ? value : undefined;
    const raw = resolveItemRecord(id, inline, ctx);
    if (!id && !raw) return undefined;
    const name = resolveItemField('name', raw, inline, ctx);
    const shortName = resolveItemField('shortName', raw, inline, ctx);
    return compact({ id: id ?? '', name, shortName }) as {
      id: string;
      name: string;
      shortName?: string;
    };
  }

  function resolveItemRefs(value: unknown, ctx: TaskContext) {
    if (!Array.isArray(value)) return undefined;
    return value.map((entry) => resolveItemRef(entry, ctx)).filter((entry) => entry !== undefined);
  }

  function resolveItemRefMatrix(value: unknown, ctx: TaskContext) {
    return resolveReferenceMatrix(value, (entry) => resolveItemRef(entry, ctx));
  }

  function resolveMapRef(value: unknown, ctx: TaskContext) {
    const id = stringId(value);
    if (!id) return undefined;
    const raw = ctx.mapsById.get(id);
    return compact({ id, name: translate(ctx.mapsEn, raw && raw.name) }) as NamedReference;
  }

  function resolveMapRefs(value: unknown, ctx: TaskContext) {
    if (!Array.isArray(value)) return undefined;
    return value.map((entry) => resolveMapRef(entry, ctx)).filter((entry) => entry !== undefined);
  }

  function resolveTraderRef(value: unknown, ctx: TaskContext) {
    const id = stringId(value);
    if (!id) return undefined;
    const raw = ctx.tradersById.get(id);
    return compact({ id, name: translate(ctx.tradersEn, raw && raw.name) }) as NamedReference;
  }

  function resolveTaskRef(value: unknown, ctx: TaskContext) {
    const id = stringId(value);
    if (!id) return undefined;
    const raw = ctx.tasksById.get(id);
    return compact({ id, name: translate(ctx.tasksEn, raw && raw.name) }) as NamedReference;
  }

  function resolveRequiredPrestige(value: unknown, ctx: TaskContext) {
    if (value === undefined) return undefined;
    const id = stringId(value);
    const inline = isRecord(value) ? value : undefined;
    const raw = (id ? ctx.prestigeById.get(id) : undefined) ?? inline;
    return normalizeRequiredPrestige(id, translate(ctx.tasksEn, raw && raw.name), raw);
  }

  function resolveZone(value: unknown, ctx: TaskContext) {
    if (!isRecord(value)) return value;
    return compact({ ...value, map: resolveMapRef(value.map, ctx) });
  }

  function adaptObjective(raw: JsonRecord, ctx: TaskContext) {
    return compact({
      ...raw,
      id: stringId(raw) ?? '',
      description: translate(ctx.tasksEn, raw.description),
      maps: resolveMapRefs(raw.maps, ctx),
      items: resolveItemRefs(raw.items, ctx),
      item: raw.item !== undefined ? resolveItemRef(raw.item, ctx) : undefined,
      markerItem: raw.markerItem !== undefined ? resolveItemRef(raw.markerItem, ctx) : undefined,
      questItem: raw.questItem !== undefined ? resolveItemRef(raw.questItem, ctx) : undefined,
      useAny: resolveItemRefs(raw.useAny, ctx),
      containsAll: resolveItemRefs(raw.containsAll, ctx),
      usingWeapon: resolveItemRefs(raw.usingWeapon, ctx),
      usingWeaponMods: resolveItemRefMatrix(raw.usingWeaponMods, ctx),
      requiredKeys: resolveItemRefMatrix(raw.requiredKeys, ctx),
      wearing: resolveItemRefMatrix(raw.wearing, ctx),
      notWearing: resolveItemRefs(raw.notWearing, ctx),
      zones: Array.isArray(raw.zones) ? raw.zones.map((zone) => resolveZone(zone, ctx)) : undefined,
      possibleLocations: Array.isArray(raw.possibleLocations)
        ? raw.possibleLocations.map((location) => resolveZone(location, ctx))
        : undefined,
    });
  }

  function normalizeReward<T>(raw: unknown, ctx: TaskContext): T | undefined {
    return adaptReward<T, TaskContext>(raw, ctx, {
      isRecord,
      compact,
      resolveItemRef,
      resolveTraderRef,
      resolveMapRef,
    });
  }

  return {
    resolveItemRef,
    resolveItemRefs,
    resolveItemRefMatrix,
    resolveMapRef,
    resolveMapRefs,
    resolveTraderRef,
    resolveTaskRef,
    resolveRequiredPrestige,
    adaptObjective,
    adaptReward: normalizeReward,
  };
}
