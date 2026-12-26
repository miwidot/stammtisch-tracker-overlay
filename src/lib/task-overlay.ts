function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Read one layer's value for `field`, failing when it has the wrong container type. */
function layerValue<T>(
  layer: Record<string, unknown>,
  field: string,
  isValid: (value: unknown) => value is T,
  kind: string
): T | undefined {
  const value = layer[field];
  if (value === undefined) return undefined;
  if (!isValid(value)) {
    throw new Error(`Task override ${field} must be ${kind}`);
  }
  return value;
}

/** Objective patches merge per objective ID; each patch merges shallowly. */
function mergeObjectivePatches(
  shared?: Record<string, unknown>,
  modeSpecific?: Record<string, unknown>
) {
  const merged = new Map(Object.entries(shared || {}));
  for (const [objectiveId, objectivePatch] of Object.entries(modeSpecific || {})) {
    const existingPatch = merged.get(objectiveId);
    merged.set(
      objectiveId,
      isRecord(existingPatch) && isRecord(objectivePatch)
        ? { ...existingPatch, ...objectivePatch }
        : objectivePatch
    );
  }
  return Object.fromEntries(merged);
}

function layeredField<T>(
  field: string,
  isValid: (value: unknown) => value is T,
  kind: string,
  combine: (shared: T | undefined, mode: T | undefined) => unknown
) {
  return (
    merged: Record<string, unknown>,
    shared: Record<string, unknown>,
    mode: Record<string, unknown>
  ) => {
    const sharedValue = layerValue(shared, field, isValid, kind);
    const modeValue = layerValue(mode, field, isValid, kind);
    if (sharedValue !== undefined || modeValue !== undefined) {
      merged[field] = combine(sharedValue, modeValue);
    }
  };
}

/**
 * Other fields are replaced by the mode layer. Additions concatenate; removals
 * union, so a mode cannot restore an objective the shared layer removes.
 */
const LAYERED_TASK_FIELDS = [
  layeredField('objectives', isRecord, 'objects', mergeObjectivePatches),
  layeredField('finishRewards', isRecord, 'objects', (shared, mode) => ({ ...shared, ...mode })),
  layeredField('objectivesAdd', Array.isArray, 'arrays', (shared, mode) => [
    ...(shared ?? []),
    ...(mode ?? []),
  ]),
  layeredField('objectivesRemove', Array.isArray, 'arrays', (shared, mode) => [
    ...new Set([...(shared ?? []), ...(mode ?? [])]),
  ]),
];

/** Merge shared and mode-specific task patches without losing nested fields. */
export function mergeTaskOverride<T extends object>(base?: T, next?: T): T {
  const shared = isRecord(base) ? base : {};
  const modeSpecific = isRecord(next) ? next : {};
  const merged: Record<string, unknown> = { ...shared, ...modeSpecific };
  for (const mergeField of LAYERED_TASK_FIELDS) mergeField(merged, shared, modeSpecific);
  return merged as T;
}

/** Validate and index task additions by their embedded task ID. */
export function indexTaskAdditions<T extends object & { id: string }>(
  additions: Record<string, T> | undefined,
  scope: string
): Map<string, T> {
  if (additions === undefined) return new Map();
  if (!isRecord(additions)) {
    throw new Error(`Task additions '${scope}' must be an object`);
  }

  const indexed = new Map<string, T>();
  for (const [sourceKey, addition] of Object.entries(additions)) {
    if (!isRecord(addition) || typeof addition.id !== 'string' || addition.id.length === 0) {
      throw new Error(`Task addition '${scope}.${sourceKey}' has no valid id`);
    }
    const trader = 'trader' in addition ? addition.trader : undefined;
    if (
      !isRecord(trader) ||
      typeof trader.name !== 'string' ||
      trader.name.length === 0 ||
      (trader.id !== undefined && typeof trader.id !== 'string')
    ) {
      throw new Error(`Task addition '${scope}.${sourceKey}' has an invalid trader`);
    }
    if (indexed.has(addition.id)) {
      throw new Error(`Task addition '${scope}' contains duplicate id '${addition.id}'`);
    }
    indexed.set(addition.id, addition);
  }
  return indexed;
}

function isDisabled(addition: object): boolean {
  return 'disabled' in addition && addition.disabled === true;
}

/** Select shared and mode-specific additions, with optional disabled entries. */
export function selectTaskAdditions<T extends object & { id: string }>(
  shared: Record<string, T> | undefined,
  modeSpecific: Record<string, T> | undefined,
  includeDisabled = false
): Map<string, T> {
  const selected = new Map<string, T>();
  for (const [id, addition] of indexTaskAdditions(shared, 'tasksAdd')) {
    if (includeDisabled || !isDisabled(addition)) selected.set(id, addition);
  }
  for (const [id, addition] of indexTaskAdditions(modeSpecific, 'mode tasksAdd')) {
    if (isDisabled(addition) && !includeDisabled) selected.delete(id);
    else selected.set(id, addition);
  }
  return selected;
}
