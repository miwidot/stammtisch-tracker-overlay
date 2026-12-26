import {
  type TaskData,
  type TaskOverride,
  type ValidationResult,
  validateAllOverrides,
  type GameMode,
  type ValidationDetail,
  SUPPORTED_GAME_MODES,
  printProgress,
} from '../../src/lib/index.js';
import { type ComparisonTaskData, comparisonTask } from '../../src/lib/task-comparison.js';
import { validObjectiveCollection } from '../../src/lib/comparison-records.js';
import { objectiveRemovalConflicts } from '../../src/lib/task-validator.js';
import { mergeTaskOverride } from '../../src/lib/task-overlay.js';
import { type TasksByMode } from './gates.js';
import { type OverlayComparisonDetail } from '../../src/lib/overlay-comparison.js';
import { printResults } from './render.js';

function applySharedTask(task: TaskData, patch: TaskOverride = {}): ComparisonTaskData {
  const source = comparisonTask(task);
  const { objectives, objectivesAdd, objectivesRemove, ...fields } = patch;
  const result = { ...source, ...fields };
  if (!validObjectiveCollection(source.objectives)) return result;
  const removed = new Set(objectivesRemove ?? []);
  const patched = source
    .objectives!.filter((objective) => !removed.has(objective.id))
    .map((objective) => ({
      ...objective,
      ...objectives?.[objective.id],
    }));
  result.objectives = [...patched, ...(objectivesAdd ?? [])] as ComparisonTaskData['objectives'];
  return result;
}

/** Mode removals must preserve the effective shared correction beneath them. */
export function validateModeTaskOverrides(
  overrides: Record<string, TaskOverride>,
  shared: Record<string, TaskOverride>,
  tasks: TaskData[]
): ValidationResult[] {
  const inherited = tasks.map((task) => applySharedTask(task, shared[task.id]));
  return validateAllOverrides(overrides, inherited).map((result) => {
    // Conflicts that only appear once the shared layer is applied (a shared
    // patch or addition of an objective this mode removes).
    const existingConflicts = new Set(
      [
        ...objectiveRemovalConflicts(overrides[result.id] ?? {}),
        ...objectiveRemovalConflicts(shared[result.id] ?? {}),
      ].map((detail) => detail.field)
    );
    const layeredConflicts = shared[result.id]
      ? objectiveRemovalConflicts(
          mergeTaskOverride(shared[result.id], overrides[result.id])
        ).filter((detail) => !existingConflicts.has(detail.field))
      : [];
    const details = [...result.details, ...layeredConflicts];
    const stillNeeded = result.stillNeeded || layeredConflicts.length > 0;
    return {
      ...result,
      stillNeeded,
      status: stillNeeded && result.status === 'FIXED' ? 'NEEDED' : result.status,
      details: details.map((detail) => ({
        ...detail,
        message: `Shared-applied baseline: ${detail.message}`,
      })),
      comparison: result.comparison?.map((row) => ({
        ...row,
        reason: `${row.reason}; shared overlay is applied before this mode correction`,
      })),
    };
  });
}

type TaskCorrectionUnit = { field: string; patch: TaskOverride };

function objectiveCorrectionUnits(
  objectives: NonNullable<TaskOverride['objectives']>
): TaskCorrectionUnit[] {
  return Object.entries(objectives).flatMap(([id, patch]) =>
    Object.entries(patch).map(([field, value]) => ({
      field: `objective:${id}:${field}`,
      patch: { objectives: { [id]: { [field]: value } } } as TaskOverride,
    }))
  );
}

function taskCorrectionUnits(patch: TaskOverride): TaskCorrectionUnit[] {
  const { objectives, objectivesRemove, ...fields } = patch;
  const units = Object.entries(fields).map(([field, value]) => ({
    field,
    patch: { [field]: value } as TaskOverride,
  }));
  // One unit per removed ID, so a live removal cannot hide one that is already
  // redundant in every mode.
  const removals = (objectivesRemove ?? []).map((id) => ({
    field: `objectivesRemove:${id}`,
    patch: { objectivesRemove: [id] } as TaskOverride,
  }));
  return [...units, ...objectiveCorrectionUnits(objectives ?? {}), ...removals];
}

function coversCorrection(shared: unknown, mode: unknown): boolean {
  if (!isCorrectionRecord(shared)) return mode !== undefined;
  if (!isCorrectionRecord(mode)) return false;
  return Object.entries(shared).every(
    ([key, value]) => Object.hasOwn(mode, key) && coversCorrection(value, mode[key])
  );
}

function isCorrectionRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchingModeUnit(
  unit: TaskCorrectionUnit,
  modePatch: TaskOverride = {}
): TaskCorrectionUnit | undefined {
  // Additions concatenate and removals union across layers, so a mode entry
  // never masks the shared one.
  if (unit.field === 'objectivesAdd' || unit.field.startsWith('objectivesRemove')) return undefined;
  return taskCorrectionUnits(modePatch).find((candidate) => candidate.field === unit.field);
}

function correctionMasked(
  id: string,
  unit: TaskCorrectionUnit,
  modePatch: TaskOverride | undefined,
  tasks: TaskData[]
): boolean {
  const modeUnit = matchingModeUnit(unit, modePatch);
  if (!modeUnit || !coversCorrection(unit.patch, modeUnit.patch)) return false;
  return independentlyNeededModeUnit(id, unit, modeUnit, tasks);
}

function independentlyNeededModeUnit(
  id: string,
  shared: TaskCorrectionUnit,
  mode: TaskCorrectionUnit,
  tasks: TaskData[]
): boolean {
  const task = tasks.find((candidate) => candidate.id === id);
  if (!task) return false;
  const baseline = applySharedTask(task, shared.patch);
  const result = validateAllOverrides({ [id]: mode.patch }, [baseline])[0];
  return (
    result.details.every((detail) => ['fixed', 'needed'].includes(detail.status)) &&
    result.details.some((detail) => detail.status === 'needed')
  );
}

function availableModeTasks(tasksByMode: TasksByMode, mode: GameMode): TaskData[] {
  return tasksByMode[mode] ?? [];
}

function unitModeResult(
  id: string,
  unit: TaskCorrectionUnit,
  mode: GameMode,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>>
): ValidationResult {
  const result = validateAllOverrides(
    { [id]: unit.patch },
    availableModeTasks(tasksByMode, mode)
  )[0];
  if (correctionMasked(id, unit, patchesByMode[mode]?.[id], availableModeTasks(tasksByMode, mode)))
    return { ...result, status: 'FIXED', stillNeeded: false, details: [] };
  if (result.status !== 'REMOVED_FROM_API') return result;
  return {
    ...result,
    status: 'NEEDED',
    stillNeeded: true,
    details: [
      {
        field: unit.field,
        status: 'check',
        message: 'Task unavailable in this mode; retirement is unverified',
      },
    ],
  };
}

function sharedUnitDetail(
  id: string,
  unit: TaskCorrectionUnit,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>>
): ValidationDetail {
  const needed = SUPPORTED_GAME_MODES.filter(
    (mode) => unitModeResult(id, unit, mode, tasksByMode, patchesByMode).stillNeeded
  );
  return {
    field: unit.field,
    status: needed.length ? 'needed' : 'fixed',
    message: needed.length
      ? `${unit.field}: keep shared correction; required or unverified in ${needed.join(', ')}`
      : `${unit.field}: redundant after shared/mode layering in every supported mode`,
  };
}

function sharedModeComparison(
  id: string,
  patch: TaskOverride,
  mode: GameMode,
  tasksByMode: TasksByMode
): OverlayComparisonDetail[] {
  const result = validateAllOverrides({ [id]: patch }, tasksByMode[mode] ?? [])[0];
  return (result.comparison ?? []).map((row) => ({
    ...row,
    field: `${mode}.${row.field}`,
    reason: `${row.reason}; raw upstream comparison, retirement also accounts for mode masking`,
  }));
}

function absentFromLoadedMode(id: string, tasks: TaskData[] | undefined): boolean {
  if (!tasks) return false;
  return !tasks.some((task) => task.id === id);
}

function absentFromEveryMode(id: string, tasksByMode: TasksByMode): boolean {
  return SUPPORTED_GAME_MODES.every((mode) => absentFromLoadedMode(id, tasksByMode[mode]));
}

function removedSharedTask(id: string): ValidationResult {
  return {
    id,
    name: id,
    status: 'REMOVED_FROM_API',
    stillNeeded: false,
    details: [
      {
        field: 'task',
        status: 'info',
        message: 'Task absent from every loaded supported mode; remove the shared override',
      },
    ],
  };
}

/** Shared retirement is authoritative only after examining every supported mode. */
export function validateSharedTaskOverrides(
  shared: Record<string, TaskOverride>,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>> = {}
): ValidationResult[] {
  return Object.entries(shared).map(([id, patch]) => {
    if (absentFromEveryMode(id, tasksByMode)) return removedSharedTask(id);
    const details = [
      ...taskCorrectionUnits(patch).map((unit) =>
        sharedUnitDetail(id, unit, tasksByMode, patchesByMode)
      ),
      // Units are judged one at a time, so check the whole patch for removals
      // that contradict its own patches or additions.
      ...objectiveRemovalConflicts(patch),
    ];
    const stillNeeded = details.some((detail) => detail.status !== 'fixed');
    const name =
      Object.values(tasksByMode)
        .flat()
        .find((task) => task.id === id)?.name ?? id;
    return {
      id,
      name,
      details,
      stillNeeded,
      status: stillNeeded ? 'NEEDED' : 'FIXED',
      comparison: SUPPORTED_GAME_MODES.flatMap((mode) =>
        sharedModeComparison(id, patch, mode, tasksByMode)
      ),
    };
  });
}

export function checkSharedTaskOverrides(
  shared: Record<string, TaskOverride>,
  tasksByMode: TasksByMode,
  patchesByMode: Partial<Record<GameMode, Record<string, TaskOverride>>> = {}
): number {
  const report = printResults(validateSharedTaskOverrides(shared, tasksByMode, patchesByMode));
  return report.obsoleteEntries + report.staleFields;
}

export function checkModeOverrides(
  mode: GameMode,
  overrides: Record<string, TaskOverride>,
  tasks: TaskData[],
  shared: Record<string, TaskOverride>
): number {
  if (Object.keys(overrides).length === 0) return 0;
  printProgress(`Validating ${mode} mode overrides...\n`);
  const report = printResults(validateModeTaskOverrides(overrides, shared, tasks), {
    titlePrefix: mode.toUpperCase(),
    overridePath: `src/overrides/modes/${mode}/tasks.json5`,
  });
  return report.obsoleteEntries + report.staleFields;
}
