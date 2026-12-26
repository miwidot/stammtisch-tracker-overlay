import {
  type TaskUnlockState,
  type EvaluatedTaskUnlockCondition,
  denseArray,
  type TaskUnlockCondition,
  isRecord,
  unknownRequirementCondition,
  type TaskContextCondition,
  type TaskAvailabilityStatus,
  type TaskUnlockDefinition,
  type TaskUnlockEvaluationOptions,
  isNonEmptyString,
  isInvalidTiming,
  hasPositiveTiming,
  type TaskUnlockEvaluation,
  isTaskRef,
} from './model.js';
import { evaluateCondition, CONDITION_HANDLERS, evaluateContextCondition } from './conditions.js';
import { type TaskData } from '../types.js';

/** Evaluate a list of task-definition conditions in order. */
function evaluateConditionList(
  conditions: unknown,
  state: TaskUnlockState,
  requirementType = 'unlock-condition'
): EvaluatedTaskUnlockCondition[] {
  if (!Array.isArray(conditions)) {
    return [malformedConditionEvaluation(conditions, requirementType)];
  }

  return denseArray(conditions).map((value) => {
    const condition = toTaskUnlockCondition(value);
    if (!condition) return malformedConditionEvaluation(value, requirementType);
    try {
      return { condition, ...evaluateCondition(condition, state) };
    } catch {
      return malformedConditionEvaluation(value, requirementType);
    }
  });
}

/** Convert untrusted definition data into a known condition or an unknown marker. */
function toTaskUnlockCondition(value: unknown): TaskUnlockCondition | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined;
  return Object.prototype.hasOwnProperty.call(CONDITION_HANDLERS, value.type)
    ? (value as unknown as TaskUnlockCondition)
    : undefined;
}

/** Report malformed definition data without allowing it to unlock a task. */
function malformedConditionEvaluation(
  value: unknown,
  requirementType: string
): EvaluatedTaskUnlockCondition {
  const condition = unknownRequirementCondition(
    isRecord(value) ? (value.requirementId ?? value.id) : undefined,
    isRecord(value) && typeof value.type === 'string' ? value.type : requirementType
  );
  return { condition, state: 'unknown', reason: 'unlock definition is malformed' };
}

/** Evaluate a required condition list, preserving a missing container as unknown. */
function evaluateRequiredConditionList(
  conditions: unknown,
  state: TaskUnlockState,
  requirementType: string
): EvaluatedTaskUnlockCondition[] {
  return conditions === undefined
    ? [malformedConditionEvaluation(undefined, requirementType)]
    : evaluateConditionList(conditions, state, requirementType);
}

/** Evaluate a list of derived context conditions in order. */
function evaluateContextList(
  conditions: readonly TaskContextCondition[],
  state: TaskUnlockState
): EvaluatedTaskUnlockCondition[] {
  return conditions.map((condition) => {
    try {
      return { condition, ...evaluateContextCondition(condition, state) };
    } catch {
      return malformedConditionEvaluation(condition, 'context');
    }
  });
}

/** Combine condition states using AND semantics. */
function allStatus(checks: readonly EvaluatedTaskUnlockCondition[]): TaskAvailabilityStatus {
  if (checks.some((check) => check.state === 'unmet')) return 'blocked';
  if (checks.some((check) => check.state === 'unknown')) return 'unknown';
  return 'available';
}

/** Combine path statuses using OR semantics. */
function anyStatus(statuses: readonly TaskAvailabilityStatus[]): TaskAvailabilityStatus {
  if (statuses.some((status) => status === 'available')) return 'available';
  if (statuses.some((status) => status === 'unknown')) return 'unknown';
  return 'blocked';
}

/** Combine path statuses using AND semantics. */
function andStatus(statuses: readonly TaskAvailabilityStatus[]): TaskAvailabilityStatus {
  if (statuses.some((status) => status === 'blocked')) return 'blocked';
  if (statuses.some((status) => status === 'unknown')) return 'unknown';
  return 'available';
}

/** Convert evaluated condition states into an OR-path status. */
function anyStatusForChecks(
  checks: readonly EvaluatedTaskUnlockCondition[]
): TaskAvailabilityStatus {
  return anyStatus(
    checks.map((check) =>
      check.state === 'met' ? 'available' : check.state === 'unmet' ? 'blocked' : 'unknown'
    )
  );
}

interface PathEvaluation {
  status: TaskAvailabilityStatus;
  blockers: EvaluatedTaskUnlockCondition[];
  unknown: EvaluatedTaskUnlockCondition[];
}

/** Evaluate the ordinary AND path, including each required OR group. */
function evaluateAndPath(
  all: readonly EvaluatedTaskUnlockCondition[],
  anyOf: readonly (readonly EvaluatedTaskUnlockCondition[])[]
): PathEvaluation {
  const allState = allStatus(all);
  const groupStatuses = anyOf.map(anyStatusForChecks);
  const status = andStatus([allState, ...groupStatuses]);
  if (status === 'available') return { status, blockers: [], unknown: [] };

  const blockers: EvaluatedTaskUnlockCondition[] = [];
  const unknown: EvaluatedTaskUnlockCondition[] = [];
  if (status === 'blocked') {
    if (allState === 'blocked') blockers.push(...all.filter((check) => check.state === 'unmet'));
    anyOf.forEach((group, index) => {
      if (groupStatuses[index] === 'blocked') {
        blockers.push(...group.filter((check) => check.state === 'unmet'));
      }
    });
  } else {
    if (allState === 'unknown') unknown.push(...all.filter((check) => check.state === 'unknown'));
    anyOf.forEach((group, index) => {
      if (groupStatuses[index] === 'unknown') {
        unknown.push(...group.filter((check) => check.state === 'unknown'));
      }
    });
  }
  return { status, blockers, unknown };
}

/** Evaluate explicit alternative branches, where any complete branch succeeds. */
function evaluateAlternativePaths(
  alternatives: readonly (readonly EvaluatedTaskUnlockCondition[])[]
): PathEvaluation {
  const paths = alternatives.map((branch) => {
    const status = allStatus(branch);
    return {
      status,
      blockers: status === 'blocked' ? branch.filter((check) => check.state === 'unmet') : [],
      unknown: status === 'unknown' ? branch.filter((check) => check.state === 'unknown') : [],
    };
  });
  const status = anyStatus(paths.map((path) => path.status));
  if (status === 'available') return { status, blockers: [], unknown: [] };

  if (status === 'unknown') {
    return {
      status,
      blockers: [],
      unknown: paths.flatMap((path) => (path.status === 'unknown' ? path.unknown : [])),
    };
  }

  return {
    status,
    blockers: paths.flatMap((path) => path.blockers),
    unknown: [],
  };
}

/** Build the task-giver trader gate when enabled by the caller. */
function traderContextCondition(
  definition: TaskUnlockDefinition,
  options: TaskUnlockEvaluationOptions
): TaskContextCondition | undefined {
  if (options.checkTraderUnlock === false || !definition.context.trader) return undefined;
  return { type: 'traderUnlocked', trader: definition.context.trader };
}

/** Build the Lightkeeper gate when enabled by the caller. */
function lightkeeperContextCondition(
  definition: TaskUnlockDefinition,
  options: TaskUnlockEvaluationOptions
): TaskContextCondition | undefined {
  if (options.checkLightkeeperAccess === false || !definition.context.lightkeeperRequired) {
    return undefined;
  }
  return { type: 'lightkeeperAccess' };
}

/** Build the account-specific map-access gate when enabled by the caller. */
function mapContextCondition(
  definition: TaskUnlockDefinition,
  options: TaskUnlockEvaluationOptions
): TaskContextCondition | undefined {
  if (options.checkMapAccess === false || !definition.context.map) return undefined;
  return { type: 'mapAccess', map: definition.context.map };
}

/** Build the delayed-availability gate when enabled and declared by the task. */
function timingContextCondition(
  task: TaskData,
  definition: TaskUnlockDefinition,
  options: TaskUnlockEvaluationOptions
): TaskContextCondition | undefined {
  const timing = definition.timing;
  if (options.checkTiming === false || !timing) {
    return undefined;
  }
  if (!isNonEmptyString(task.id) || (!isInvalidTiming(timing) && !hasPositiveTiming(timing))) {
    return undefined;
  }
  return { type: 'availabilityTiming', task: { id: task.id, name: task.name }, timing };
}

/** Build the account-context gates enabled for one evaluation. */
function contextConditionsForTask(
  task: TaskData,
  definition: TaskUnlockDefinition,
  options: TaskUnlockEvaluationOptions
): TaskContextCondition[] {
  return [
    traderContextCondition(definition, options),
    lightkeeperContextCondition(definition, options),
    mapContextCondition(definition, options),
    timingContextCondition(task, definition, options),
  ].filter((condition): condition is TaskContextCondition => condition !== undefined);
}

/** Select the ordinary or explicit alternative unlock path. */
function evaluateUnlockPath(
  definition: TaskUnlockDefinition,
  basePath: PathEvaluation,
  alternatives: readonly (readonly EvaluatedTaskUnlockCondition[])[]
): PathEvaluation {
  if (!definition.alternatives?.length) return basePath;

  const alternativePath = evaluateAlternativePaths(alternatives);
  const candidates =
    definition.alternativesExclusive === false ? [basePath, alternativePath] : [alternativePath];
  const status = anyStatus(candidates.map((candidate) => candidate.status));
  if (status === 'blocked') {
    return { status, blockers: candidates.flatMap((candidate) => candidate.blockers), unknown: [] };
  }
  if (status === 'unknown') {
    return { status, blockers: [], unknown: candidates.flatMap((candidate) => candidate.unknown) };
  }
  return { status, blockers: [], unknown: [] };
}

/** Keep only the conditions that explain the final combined status. */
function collectPathIssues(
  status: TaskAvailabilityStatus,
  commonPath: PathEvaluation,
  unlockPath: PathEvaluation
): Pick<PathEvaluation, 'blockers' | 'unknown'> {
  if (status === 'blocked') {
    return {
      blockers: [
        ...(commonPath.status === 'blocked' ? commonPath.blockers : []),
        ...(unlockPath.status === 'blocked' ? unlockPath.blockers : []),
      ],
      unknown: [],
    };
  }
  if (status === 'unknown') {
    return {
      blockers: [],
      unknown: [
        ...(commonPath.status === 'unknown' ? commonPath.unknown : []),
        ...(unlockPath.status === 'unknown' ? unlockPath.unknown : []),
      ],
    };
  }
  return { blockers: [], unknown: [] };
}

function readContext(contextValue: unknown, all: EvaluatedTaskUnlockCondition[]) {
  const safeContext: TaskUnlockDefinition['context'] = {};
  if (!isRecord(contextValue)) return safeContext;
  let malformedContext = Object.keys(contextValue).some(
    (key) => !['trader', 'map', 'lightkeeperRequired'].includes(key)
  );
  for (const field of ['trader', 'map'] as const) {
    const ref = contextValue[field];
    if (ref === undefined) continue;
    if (isTaskRef(ref)) safeContext[field] = ref;
    else malformedContext = true;
  }
  if (contextValue.lightkeeperRequired === true) safeContext.lightkeeperRequired = true;
  else if (contextValue.lightkeeperRequired !== undefined) malformedContext = true;
  if (malformedContext) all.push(malformedConditionEvaluation(contextValue, 'context'));

  return safeContext;
}

function readTiming(rawDefinition: Record<string, unknown>, all: EvaluatedTaskUnlockCondition[]) {
  const rawTiming = rawDefinition.timing;
  if (rawTiming !== undefined && !isRecord(rawTiming)) {
    all.push(malformedConditionEvaluation(rawTiming, 'timing'));
  } else if (isRecord(rawTiming)) {
    const timingKeys = Object.keys(rawTiming);
    if (
      timingKeys.length === 0 ||
      timingKeys.some((key) => key !== 'minSeconds' && key !== 'maxSeconds')
    ) {
      all.push(malformedConditionEvaluation(rawTiming, 'timing'));
    }
  }

  return rawTiming;
}

function evaluateGroups(rawDefinition: Record<string, unknown>, accountState: TaskUnlockState) {
  const anyOfValue = rawDefinition.anyOf;
  const anyOf =
    anyOfValue === undefined
      ? [[malformedConditionEvaluation(undefined, 'anyOf')]]
      : Array.isArray(anyOfValue)
        ? denseArray(anyOfValue).map((group) =>
            Array.isArray(group) && group.length === 0
              ? [malformedConditionEvaluation(group, 'taskRequirementGroup')]
              : evaluateConditionList(group, accountState, 'taskRequirementGroup')
          )
        : [[malformedConditionEvaluation(anyOfValue, 'anyOf')]];

  return anyOf;
}

function evaluateAlternatives(
  rawDefinition: Record<string, unknown>,
  accountState: TaskUnlockState
) {
  const rawAlternatives = rawDefinition.alternatives;
  const alternativesDefinition =
    rawAlternatives === undefined
      ? undefined
      : Array.isArray(rawAlternatives)
        ? rawAlternatives.length > 0
          ? rawAlternatives
          : [[unknownRequirementCondition(undefined, 'alternatives')]]
        : [[unknownRequirementCondition(undefined, 'alternatives')]];
  const alternatives =
    rawAlternatives === undefined
      ? []
      : Array.isArray(rawAlternatives)
        ? rawAlternatives.length === 0
          ? [[malformedConditionEvaluation(rawAlternatives, 'alternatives')]]
          : denseArray(rawAlternatives).map((branch) =>
              Array.isArray(branch) && branch.length === 0
                ? [malformedConditionEvaluation(branch, 'alternative')]
                : evaluateConditionList(branch, accountState, 'alternative')
            )
        : [[malformedConditionEvaluation(rawAlternatives, 'alternatives')]];

  return { alternativesDefinition, alternatives };
}

function readUnlockInputs(
  task: TaskData,
  definition: TaskUnlockDefinition,
  state: TaskUnlockState,
  options: TaskUnlockEvaluationOptions
) {
  const taskRecord: Record<string, unknown> = isRecord(task) ? task : {};
  const safeTask = taskRecord as unknown as TaskData;
  const rawDefinition: Record<string, unknown> = isRecord(definition) ? definition : {};
  const accountState: TaskUnlockState = isRecord(state) ? (state as TaskUnlockState) : {};
  const evaluationOptions: TaskUnlockEvaluationOptions = isRecord(options)
    ? (options as TaskUnlockEvaluationOptions)
    : {};
  const contextValue = rawDefinition.context;
  const all = evaluateRequiredConditionList(rawDefinition.all, accountState, 'all');
  const taskRequirements = evaluateRequiredConditionList(
    rawDefinition.taskRequirements,
    accountState,
    'taskRequirements'
  );
  if (!isRecord(contextValue)) all.push(malformedConditionEvaluation(contextValue, 'context'));
  if (!isNonEmptyString(taskRecord.id) || !isNonEmptyString(taskRecord.name)) {
    all.push(malformedConditionEvaluation(task, 'task'));
  }

  return {
    safeTask,
    rawDefinition,
    accountState,
    evaluationOptions,
    contextValue,
    all,
    taskRequirements,
  };
}

/** Evaluate a normalized task definition against an account snapshot. */
export function evaluateTaskUnlock(
  task: TaskData,
  definition: TaskUnlockDefinition,
  state: TaskUnlockState,
  options: TaskUnlockEvaluationOptions = {}
): TaskUnlockEvaluation {
  const {
    safeTask,
    rawDefinition,
    accountState,
    evaluationOptions,
    contextValue,
    all,
    taskRequirements,
  } = readUnlockInputs(task, definition, state, options);

  const safeContext = readContext(contextValue, all);

  const rawTiming = readTiming(rawDefinition, all);

  const anyOf = evaluateGroups(rawDefinition, accountState);

  const { alternativesDefinition, alternatives } = evaluateAlternatives(
    rawDefinition,
    accountState
  );

  const safeDefinition = {
    ...rawDefinition,
    context: safeContext,
    timing: isRecord(rawTiming) ? rawTiming : undefined,
    alternatives: alternativesDefinition,
  } as unknown as TaskUnlockDefinition;
  if (
    alternativesDefinition &&
    rawDefinition.alternativesExclusive !== undefined &&
    typeof rawDefinition.alternativesExclusive !== 'boolean'
  ) {
    all.push(malformedConditionEvaluation(rawDefinition.alternativesExclusive, 'alternatives'));
  }
  const contextConditions = contextConditionsForTask(safeTask, safeDefinition, evaluationOptions);
  const context = evaluateContextList(contextConditions, accountState);

  const commonPath = evaluateAndPath([...all, ...context], []);
  const basePath = evaluateAndPath(taskRequirements, anyOf);
  const unlockPath = evaluateUnlockPath(safeDefinition, basePath, alternatives);

  const status = andStatus([commonPath.status, unlockPath.status]);
  const { blockers, unknown } = collectPathIssues(status, commonPath, unlockPath);

  return {
    status,
    all,
    taskRequirements,
    anyOf,
    alternatives,
    context,
    blockers,
    unknown,
  };
}
