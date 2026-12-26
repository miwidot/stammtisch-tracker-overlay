import {
  type TaskUnlockCompareMethod,
  type EvaluatedTaskUnlockCondition,
  isFiniteNumber,
  isCompareMethod,
  type TaskUnlockCondition,
  type TaskUnlockState,
  isNonEmptyString,
  isTaskRef,
  denseArray,
  isValidPrestigeRequirement,
  isRecord,
  type TaskUnlockTiming,
  isInvalidTiming,
  type TaskContextCondition,
} from './model.js';

/** BSG quest status codes accepted by the evaluator when a profile is numeric. */
const TASK_STATUS_NAMES: Readonly<Record<number, string>> = {
  0: 'locked',
  1: 'availableForStart',
  2: 'active',
  3: 'availableForFinish',
  4: 'complete',
  5: 'failed',
  6: 'failedRestartable',
  7: 'markedFailed',
  8: 'expired',
  9: 'availableAfter',
};

const STATUS_ALIASES: Readonly<Record<string, string>> = {
  completed: 'complete',
  success: 'complete',
  accepted: 'active',
  started: 'active',
  availableforstart: 'availableForStart',
  availableforfinish: 'availableForFinish',
  availableafter: 'availableAfter',
  fail: 'failed',
  failedrestartable: 'failedRestartable',
  markedasfailed: 'markedFailed',
  markedfailed: 'markedFailed',
  expired: 'expired',
};

const CANONICAL_TASK_STATUSES = new Set(Object.values(TASK_STATUS_NAMES));

/** Apply a supported comparison operator to two numeric values. */
function compare(actual: number, method: TaskUnlockCompareMethod, expected: number): boolean {
  switch (method) {
    case '>=':
      return actual >= expected;
    case '<=':
      return actual <= expected;
    case '>':
      return actual > expected;
    case '<':
      return actual < expected;
    case '=':
    case '==':
      return actual === expected;
  }
}

/** Map numeric/profile status spellings to canonical names when well-formed. */
export function normalizeTaskStatus(status: unknown): string | undefined {
  if (typeof status === 'number') {
    return Number.isFinite(status) ? TASK_STATUS_NAMES[status] : undefined;
  }
  if (typeof status !== 'string') return undefined;

  const normalized = status.toLowerCase().replace(/[\s_-]/g, '');
  if (normalized.length === 0) return undefined;
  const canonical = STATUS_ALIASES[normalized] ?? normalized;
  return CANONICAL_TASK_STATUSES.has(canonical) ? canonical : undefined;
}

/** Evaluate a numeric comparison, treating missing or non-finite input as unknown. */
function numberState(
  value: number | undefined,
  method: TaskUnlockCompareMethod,
  expected: number
): EvaluatedTaskUnlockCondition['state'] {
  if (!isFiniteNumber(value) || !isFiniteNumber(expected) || !isCompareMethod(method)) {
    return 'unknown';
  }
  return compare(value, method, expected) ? 'met' : 'unmet';
}

type ConditionEvaluation = Pick<EvaluatedTaskUnlockCondition, 'state' | 'reason'>;

/** Evaluate a numeric condition and format its human-readable explanation. */
function evaluateNumericCondition(
  value: number | undefined,
  method: TaskUnlockCompareMethod,
  expected: number,
  label: string
): ConditionEvaluation {
  const result = numberState(value, method, expected);
  return {
    state: result,
    reason: result === 'unknown' ? `${label} is not present` : `${label} ${method} ${expected}`,
  };
}

/** Evaluate a player-level condition. */
function evaluatePlayerLevelCondition(
  condition: Extract<TaskUnlockCondition, { type: 'playerLevel' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (condition.compareMethod !== '>=') {
    return { state: 'unknown', reason: 'player level comparison is invalid' };
  }
  return evaluateNumericCondition(
    state.playerLevel,
    condition.compareMethod,
    condition.value,
    'player level'
  );
}

/** Evaluate a faction condition. */
function evaluateFactionCondition(
  condition: Extract<TaskUnlockCondition, { type: 'faction' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (!isNonEmptyString(state.faction) || !isNonEmptyString(condition.faction)) {
    return { state: 'unknown', reason: 'faction is not present or invalid' };
  }
  return {
    state: state.faction.toLowerCase() === condition.faction.toLowerCase() ? 'met' : 'unmet',
    reason: `faction is ${condition.faction}`,
  };
}

/** A match is meaningful only when every status on both sides is supported. */
function matchTaskStatuses(accepted: string[], actual: unknown[]): ConditionEvaluation {
  const acceptedStatuses = denseArray(accepted).map(normalizeTaskStatus);
  const actualStatuses = denseArray(actual).map(normalizeTaskStatus);
  if (acceptedStatuses.includes(undefined) || actualStatuses.includes(undefined)) {
    return { state: 'unknown', reason: 'task status contains an invalid value' };
  }

  const allowed = new Set(acceptedStatuses);
  const matches = actualStatuses.some((status) => allowed.has(status));
  return {
    state: matches ? 'met' : 'unmet',
    reason: `task status is one of: ${accepted.join(', ')}`,
  };
}

/** Evaluate one task-status condition, including its accepted status aliases. */
function evaluateTaskStatusCondition(
  condition: Extract<TaskUnlockCondition, { type: 'taskStatus' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (!isTaskRef(condition.task)) {
    return { state: 'unknown', reason: 'task status requirement has an invalid task' };
  }
  if (!Array.isArray(condition.statuses) || condition.statuses.length === 0) {
    return { state: 'unknown', reason: 'task status requirement has no supported statuses' };
  }
  const actual = state.taskStatuses?.[condition.task.id];
  if (actual === undefined) return { state: 'unknown', reason: 'task status is not present' };
  const statuses = Array.isArray(actual) ? actual : [actual];
  if (statuses.length === 0) {
    return { state: 'unknown', reason: 'task status is empty' };
  }

  return matchTaskStatuses(condition.statuses, statuses);
}

/** Evaluate a trader level or reputation condition. */
function evaluateTraderCondition(
  condition: Extract<TaskUnlockCondition, { type: 'traderLevel' | 'traderReputation' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (
    !isNonEmptyString(condition.requirementId) ||
    !isTaskRef(condition.trader) ||
    !isCompareMethod(condition.compareMethod) ||
    !isFiniteNumber(condition.value)
  ) {
    return { state: 'unknown', reason: 'trader requirement definition is invalid' };
  }
  const values = condition.type === 'traderLevel' ? state.traderLevels : state.traderReputation;
  const label = condition.type === 'traderLevel' ? 'trader level' : 'trader reputation';
  return evaluateNumericCondition(
    values?.[condition.trader.id],
    condition.compareMethod,
    condition.value,
    label
  );
}

/** Evaluate a persistent global-variable condition. */
function evaluateGlobalVariableCondition(
  condition: Extract<TaskUnlockCondition, { type: 'globalVariable' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (
    !isNonEmptyString(condition.requirementId) ||
    !isNonEmptyString(condition.variableId) ||
    !isCompareMethod(condition.compareMethod) ||
    !isFiniteNumber(condition.value)
  ) {
    return { state: 'unknown', reason: 'global variable requirement definition is invalid' };
  }
  return evaluateNumericCondition(
    state.globalVariables?.[condition.variableId],
    condition.compareMethod,
    condition.value,
    `global variable ${condition.variableId}`
  );
}

/** An explicit flag takes precedence over the completed-ID list, even if malformed. */
function dialogueFlag(requirementId: string, state: TaskUnlockState): boolean | undefined {
  const { dialogues, completedConditionIds } = state;
  if (dialogues && Object.prototype.hasOwnProperty.call(dialogues, requirementId)) {
    const flag = dialogues[requirementId];
    return typeof flag === 'boolean' ? flag : undefined;
  }

  if (!Array.isArray(completedConditionIds)) return undefined;
  const ids = denseArray(completedConditionIds);
  return ids.every(isNonEmptyString) ? ids.includes(requirementId) : undefined;
}

/** Evaluate a trader-dialogue acknowledgement condition. */
function evaluateDialogueCondition(
  condition: Extract<TaskUnlockCondition, { type: 'dialogue' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (
    !isNonEmptyString(condition.requirementId) ||
    !Array.isArray(condition.traders) ||
    condition.traders.length === 0 ||
    !denseArray(condition.traders).every(isTaskRef)
  ) {
    return { state: 'unknown', reason: 'dialogue requirement definition is invalid' };
  }
  const value = dialogueFlag(condition.requirementId, state);
  if (value === undefined) return { state: 'unknown', reason: 'dialogue flag is not present' };
  return { state: value ? 'met' : 'unmet', reason: 'required trader dialogue is acknowledged' };
}

/** Evaluate a prestige-level condition. */
function evaluatePrestigeCondition(
  condition: Extract<TaskUnlockCondition, { type: 'prestigeLevel' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (
    !isValidPrestigeRequirement(condition.prestige) ||
    condition.compareMethod !== '>=' ||
    condition.value !== condition.prestige.prestigeLevel
  ) {
    return { state: 'unknown', reason: 'prestige requirement is malformed' };
  }
  return evaluateNumericCondition(
    state.prestigeLevel,
    condition.compareMethod,
    condition.value,
    'prestige level'
  );
}

/** Evaluate an explicit story-chapter progress condition. */
function evaluateStoryChapterCondition(
  condition: Extract<TaskUnlockCondition, { type: 'storyChapterProgress' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (!isTaskRef(condition.storyChapter)) {
    return { state: 'unknown', reason: 'story chapter requirement definition is invalid' };
  }
  const value = state.storyChapters?.[condition.storyChapter.id];
  if (typeof value !== 'boolean') {
    return { state: 'unknown', reason: 'story chapter progress is not present or invalid' };
  }
  return {
    state: value ? 'met' : 'unmet',
    reason: 'story chapter has reached the unlock point',
  };
}

/**
 * Read a boolean from a two-level map using own properties only, so inherited
 * or prototype-supplied values cannot be mistaken for recorded account state.
 */
function ownNestedBoolean(map: unknown, outerKey: string, innerKey: string): boolean | undefined {
  if (!isRecord(map) || !Object.prototype.hasOwnProperty.call(map, outerKey)) return undefined;
  const inner = map[outerKey];
  if (!isRecord(inner) || !Object.prototype.hasOwnProperty.call(inner, innerKey)) return undefined;
  const value = inner[innerKey];
  return typeof value === 'boolean' ? value : undefined;
}

/** Only explicit completion of the named objective satisfies an objective gate. */
function evaluateStoryObjectiveCondition(
  condition: Extract<TaskUnlockCondition, { type: 'storyObjective' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (
    !isNonEmptyString(condition.requirementId) ||
    !isTaskRef(condition.storyChapter) ||
    !isTaskRef(condition.objective)
  ) {
    return { state: 'unknown', reason: 'story objective requirement definition is invalid' };
  }
  const value = ownNestedBoolean(
    state.storyObjectives,
    condition.storyChapter.id,
    condition.objective.id
  );
  if (value === undefined) {
    return { state: 'unknown', reason: 'story objective completion is not present or invalid' };
  }
  return {
    state: value ? 'met' : 'unmet',
    reason: value
      ? `story objective completed: ${condition.objective.name}`
      : `requires story objective: ${condition.objective.name}`,
  };
}

/** Preserve unsupported conditions as unknown instead of guessing their state. */
function evaluateUnknownCondition(
  condition: Extract<TaskUnlockCondition, { type: 'unknown' }>
): ConditionEvaluation {
  return {
    state: 'unknown',
    reason: `unsupported requirement type: ${condition.requirementType}`,
  };
}

type ConditionHandlers = {
  [Type in TaskUnlockCondition['type']]: (
    condition: TaskUnlockCondition & { type: Type },
    state: TaskUnlockState
  ) => ConditionEvaluation;
};

export const CONDITION_HANDLERS: ConditionHandlers = {
  playerLevel: evaluatePlayerLevelCondition,
  faction: evaluateFactionCondition,
  taskStatus: evaluateTaskStatusCondition,
  traderLevel: evaluateTraderCondition,
  traderReputation: evaluateTraderCondition,
  globalVariable: evaluateGlobalVariableCondition,
  dialogue: evaluateDialogueCondition,
  prestigeLevel: evaluatePrestigeCondition,
  storyChapterProgress: evaluateStoryChapterCondition,
  storyObjective: evaluateStoryObjectiveCondition,
  unknown: (condition) => evaluateUnknownCondition(condition),
};

/** Evaluate one static task-start condition against account state. */
export function evaluateCondition(
  condition: TaskUnlockCondition,
  state: TaskUnlockState
): ConditionEvaluation {
  const handler = CONDITION_HANDLERS[condition.type] as (
    condition: TaskUnlockCondition,
    state: TaskUnlockState
  ) => ConditionEvaluation;
  return handler(condition, state);
}

/** Evaluate a delayed-availability condition against the account clock state. */
function evaluateTiming(
  taskId: string,
  timing: TaskUnlockTiming,
  state: TaskUnlockState
): ConditionEvaluation {
  const since = state.taskAvailableSince?.[taskId];
  if (!isFiniteNumber(since) || !isFiniteNumber(state.nowSeconds)) {
    return { state: 'unknown', reason: 'availability timing state is not present' };
  }

  if (isInvalidTiming(timing)) {
    return { state: 'unknown', reason: 'availability timing definition is invalid' };
  }

  return evaluateElapsedDelay(state.nowSeconds - since, timing);
}

/** A variable delay is uncertain from the minimum until the maximum is reached. */
function evaluateElapsedDelay(elapsed: number, timing: TaskUnlockTiming): ConditionEvaluation {
  if (!Number.isFinite(elapsed)) {
    return { state: 'unknown', reason: 'availability timing state is invalid' };
  }
  const min = timing.minSeconds ?? 0;
  const max = timing.maxSeconds ?? min;
  if (elapsed < min) {
    return { state: 'unmet', reason: `availability delay is at least ${min} seconds` };
  }
  if (elapsed < max) {
    return {
      state: 'unknown',
      reason: `availability delay is between ${min} and ${max} seconds`,
    };
  }
  return { state: 'met', reason: 'availability delay has elapsed' };
}

/** Evaluate a task-giver trader unlock condition. */
function evaluateTraderUnlockedCondition(
  condition: Extract<TaskContextCondition, { type: 'traderUnlocked' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  const value = state.traderUnlocked?.[condition.trader.id];
  if (typeof value !== 'boolean') {
    return { state: 'unknown', reason: 'trader unlock state is not present or invalid' };
  }
  return { state: value ? 'met' : 'unmet', reason: 'task-giver trader is unlocked' };
}

/** Evaluate a Lightkeeper access condition. */
function evaluateLightkeeperCondition(
  _condition: Extract<TaskContextCondition, { type: 'lightkeeperAccess' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  if (typeof state.lightkeeperUnlocked !== 'boolean') {
    return { state: 'unknown', reason: 'Lightkeeper unlock state is not present or invalid' };
  }
  return {
    state: state.lightkeeperUnlocked ? 'met' : 'unmet',
    reason: 'Lightkeeper access is unlocked',
  };
}

/** Evaluate account-specific access to a task's map. */
function evaluateMapAccessCondition(
  condition: Extract<TaskContextCondition, { type: 'mapAccess' }>,
  state: TaskUnlockState
): ConditionEvaluation {
  const value = state.mapAccess?.[condition.map.id];
  if (typeof value !== 'boolean') {
    return { state: 'unknown', reason: 'map access state is not present or invalid' };
  }
  return { state: value ? 'met' : 'unmet', reason: 'task map is accessible' };
}

type ContextConditionHandlers = {
  [Type in TaskContextCondition['type']]: (
    condition: Extract<TaskContextCondition, { type: Type }>,
    state: TaskUnlockState
  ) => ConditionEvaluation;
};

const CONTEXT_CONDITION_HANDLERS: ContextConditionHandlers = {
  traderUnlocked: evaluateTraderUnlockedCondition,
  lightkeeperAccess: evaluateLightkeeperCondition,
  mapAccess: evaluateMapAccessCondition,
  availabilityTiming: (condition, state) =>
    evaluateTiming(condition.task.id, condition.timing, state),
};

/** Evaluate one account-context condition against profile state. */
export function evaluateContextCondition(
  condition: TaskContextCondition,
  state: TaskUnlockState
): ConditionEvaluation {
  const handler = CONTEXT_CONDITION_HANDLERS[condition.type] as (
    condition: TaskContextCondition,
    state: TaskUnlockState
  ) => ConditionEvaluation;
  return handler(condition, state);
}
