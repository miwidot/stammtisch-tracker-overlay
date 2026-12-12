/**
 * Deterministic task-availability model.
 *
 * json.tarkov.dev publishes task definitions, not a player's current quest,
 * trader, map, dialogue, or global-variable state. This module turns the
 * definition into a small boolean model and evaluates it only when the
 * corresponding account state is supplied.
 */

export {
  type TaskUnlockCompareMethod,
  type RequirementState,
  type TaskAvailabilityStatus,
  type TaskStatusValue,
  type TaskUnlockStoryChapter,
  type TaskUnlockDerivationOptions,
  type TaskUnlockCondition,
  type TaskUnlockState,
  type TaskUnlockEvaluationOptions,
  type TaskUnlockTiming,
  type TaskUnlockDefinition,
  type EvaluatedTaskUnlockCondition,
  type TaskContextCondition,
  type TaskUnlockEvaluation,
} from './task-unlocks/model.js';
export { normalizeTaskStatus } from './task-unlocks/conditions.js';
export { deriveTaskUnlockDefinition, withTaskUnlockAlternatives } from './task-unlocks/derive.js';
export { evaluateTaskUnlock } from './task-unlocks/evaluate.js';
