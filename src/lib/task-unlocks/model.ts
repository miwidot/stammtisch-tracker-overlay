import { type StoryChapter, type TaskKeyRequirement } from '../types.js';

export type TaskUnlockCompareMethod = '>=' | '<=' | '>' | '<' | '=' | '==';
export type RequirementState = 'met' | 'unmet' | 'unknown';
export type TaskAvailabilityStatus = 'available' | 'blocked' | 'unknown';
export type TaskStatusValue = string | number;

type TaskRef = { id: string; name: string };

/** Check the non-array object shape used by remote JSON records. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Check identifiers and labels that must contain a value at runtime. */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Materialize array holes as undefined so malformed entries cannot be skipped. */
export function denseArray<T>(values: readonly T[]): T[] {
  return Array.from({ length: values.length }, (_, index) => values[index]);
}

/** Story-chapter fields needed to derive explicit task unlock alternatives. */
export type TaskUnlockStoryChapter = Pick<StoryChapter, 'id' | 'name' | 'questUnlocks'>;

/** Optional overlay data that contributes unlock paths beyond the API task. */
export interface TaskUnlockDerivationOptions {
  storyChapters?: Readonly<Record<string, TaskUnlockStoryChapter>>;
}

/** A single condition that must be evaluated against player state. */
export type TaskUnlockCondition =
  | {
      type: 'playerLevel';
      compareMethod: '>=';
      value: number;
    }
  | {
      type: 'faction';
      faction: string;
    }
  | {
      type: 'taskStatus';
      task: TaskRef;
      /** Accepted task states are ORed within this one condition. */
      statuses: string[];
    }
  | {
      type: 'traderLevel' | 'traderReputation';
      requirementId: string;
      trader: TaskRef;
      compareMethod: TaskUnlockCompareMethod;
      value: number;
    }
  | {
      type: 'globalVariable';
      /** BSG condition id, distinct from the variable being compared. */
      requirementId: string;
      variableId: string;
      compareMethod: TaskUnlockCompareMethod;
      value: number;
    }
  | {
      type: 'dialogue';
      /** BSG condition id recorded when the required trader interaction occurs. */
      requirementId: string;
      traders: TaskRef[];
    }
  | {
      type: 'prestigeLevel';
      prestige: { id?: string; name: string; prestigeLevel: number };
      compareMethod: '>=';
      value: number;
    }
  | {
      type: 'storyObjective';
      requirementId: string;
      storyChapter: TaskRef;
      objective: TaskRef;
    }
  | {
      /** Explicit story progress supplied by the story-chapter overlay. */
      type: 'storyChapterProgress';
      storyChapter: TaskRef;
    }
  | {
      /** A future upstream condition that this version does not understand. */
      type: 'unknown';
      requirementId: string;
      requirementType: string;
    };

/** Player/account state needed to evaluate a task definition. */
export interface TaskUnlockState {
  playerLevel?: number;
  faction?: string;
  prestigeLevel?: number;
  /** Accepts BSG numeric status codes or normalized/string status names. */
  taskStatuses?: Record<string, TaskStatusValue | TaskStatusValue[]>;
  traderLevels?: Record<string, number>;
  traderReputation?: Record<string, number>;
  /** True only after the trader is unlocked for this account/mode. */
  traderUnlocked?: Record<string, boolean>;
  /** True after the account has unlocked the Lightkeeper chain. */
  lightkeeperUnlocked?: boolean;
  /** Resolved numeric values keyed by condition target (scalar or group ID). */
  globalVariables?: Record<string, number>;
  /** Dialogue requirement IDs acknowledged by the player. */
  dialogues?: Record<string, boolean>;
  /** Alternative input for profiles that expose completed BSG condition IDs. */
  completedConditionIds?: string[];
  /** Story chapter progress, keyed by the addition's chapter ID. */
  storyChapters?: Record<string, boolean>;
  /** Explicit objective completion, keyed by chapter ID then objective ID. */
  storyObjectives?: Record<string, Record<string, boolean>>;
  /** Current epoch time in seconds, used for delayed availability. */
  nowSeconds?: number;
  /** Time at which this task's non-delay conditions became satisfied. */
  taskAvailableSince?: Record<string, number>;
  /** Account-specific map access, separate from static map entry rules. */
  mapAccess?: Record<string, boolean>;
}

/** Optional switches for callers that do not have one of the account feeds. */
export interface TaskUnlockEvaluationOptions {
  checkTraderUnlock?: boolean;
  checkLightkeeperAccess?: boolean;
  checkMapAccess?: boolean;
  checkTiming?: boolean;
}

export interface TaskUnlockTiming {
  minSeconds?: number;
  maxSeconds?: number;
}

/** Reject negative, non-finite, or contradictory delayed-availability bounds. */
export function isInvalidTiming(timing: TaskUnlockTiming): boolean {
  return (
    (timing.minSeconds !== undefined &&
      (!isFiniteNumber(timing.minSeconds) || timing.minSeconds < 0)) ||
    (timing.maxSeconds !== undefined &&
      (!isFiniteNumber(timing.maxSeconds) || timing.maxSeconds < 0)) ||
    (isFiniteNumber(timing.minSeconds) &&
      isFiniteNumber(timing.maxSeconds) &&
      timing.maxSeconds < timing.minSeconds)
  );
}

/** Check whether valid timing bounds include a positive delay. */
export function hasPositiveTiming(timing: TaskUnlockTiming): boolean {
  return (timing.minSeconds ?? 0) > 0 || (timing.maxSeconds ?? 0) > 0;
}

/**
 * Normalized task availability.
 *
 * `all` is always required. `taskRequirements` are also ANDed, and each
 * `anyOf` group requires one entry. `alternatives` are complete
 * task-prerequisite branches. When alternatives are present,
 * `alternativesExclusive: false` ORs them with the ordinary task path, while
 * `true` uses only the explicit alternatives; without alternatives, the
 * ordinary path is always used. The common `all` conditions still apply.
 * Statuses inside one taskStatus condition are ORed.
 */
export interface TaskUnlockDefinition {
  all: TaskUnlockCondition[];
  taskRequirements: TaskUnlockCondition[];
  anyOf: TaskUnlockCondition[][];
  alternatives?: TaskUnlockCondition[][];
  alternativesExclusive?: boolean;
  context: {
    trader?: TaskRef;
    map?: TaskRef;
    lightkeeperRequired?: true;
  };
  timing?: TaskUnlockTiming;
  /** Completion/raid-entry requirements, deliberately not start gates. */
  completion?: {
    neededKeys: TaskKeyRequirement[];
  };
}

/** An evaluated condition, including an explanation suitable for UI/debugging. */
export interface EvaluatedTaskUnlockCondition {
  condition: TaskUnlockCondition | TaskContextCondition;
  state: RequirementState;
  reason: string;
}

/** Conditions derived from task context rather than the task's start list. */
export type TaskContextCondition =
  | { type: 'traderUnlocked'; trader: TaskRef }
  | { type: 'lightkeeperAccess' }
  | { type: 'mapAccess'; map: TaskRef }
  | { type: 'availabilityTiming'; task: TaskRef; timing: TaskUnlockTiming };

export interface TaskUnlockEvaluation {
  status: TaskAvailabilityStatus;
  all: EvaluatedTaskUnlockCondition[];
  taskRequirements: EvaluatedTaskUnlockCondition[];
  anyOf: EvaluatedTaskUnlockCondition[][];
  alternatives: EvaluatedTaskUnlockCondition[][];
  context: EvaluatedTaskUnlockCondition[];
  /** Only conditions relevant to the resulting blocked/unknown status. */
  blockers: EvaluatedTaskUnlockCondition[];
  unknown: EvaluatedTaskUnlockCondition[];
}

/** Check the runtime shape needed by a task-status condition. */
export function isTaskRef(value: unknown): value is TaskRef {
  return isRecord(value) && isNonEmptyString(value.id) && isNonEmptyString(value.name);
}

/** Check the comparison operators accepted by numeric unlock conditions. */
export function isCompareMethod(value: unknown): value is TaskUnlockCompareMethod {
  return (
    value === '>=' ||
    value === '<=' ||
    value === '>' ||
    value === '<' ||
    value === '=' ||
    value === '=='
  );
}

/** Check whether a value is a finite numeric requirement. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Check the runtime shape of a prestige requirement and its level. */
export function isValidPrestigeRequirement(
  value: unknown
): value is { id?: string; name: string; prestigeLevel: number } {
  return (
    isRecord(value) &&
    isNonEmptyString(value.name) &&
    (value.id === undefined || isNonEmptyString(value.id)) &&
    isFiniteNumber(value.prestigeLevel) &&
    value.prestigeLevel >= 0
  );
}

/** Treat malformed upstream conditions as unknown so they cannot unlock a task. */
export function unknownRequirementCondition(
  requirementId: unknown,
  requirementType: unknown
): TaskUnlockCondition {
  return {
    type: 'unknown',
    requirementId:
      typeof requirementId === 'string' && requirementId.length > 0
        ? requirementId
        : 'malformed-requirement',
    requirementType:
      typeof requirementType === 'string' && requirementType.length > 0
        ? requirementType
        : 'malformed',
  };
}
